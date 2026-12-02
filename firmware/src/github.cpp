#include "github.h"

#include <ESP8266WiFi.h>
#include <LittleFS.h>
#include <WiFiClientSecureBearSSL.h>

#include "certs.h"
#include "config.h"
#include "secrets.h"

char githubLastError[96] = "";
char githubSha[48] = "";  // sha of the current file version in the repo (empty = unknown)

static const char* HOST = "api.github.com";

static BearSSL::X509List* trustAnchors() {
  static BearSSL::X509List* ta = nullptr;
  if (!ta) ta = new BearSSL::X509List(GITHUB_CA_PEM);
  return ta;
}

static bool connect(BearSSL::WiFiClientSecure& c) {
  c.setTrustAnchors(trustAnchors());
  c.setTimeout(HTTP_TIMEOUT_MS);
  // Small buffers need server-side MFLN (api.github.com supports it).
  if (c.probeMaxFragmentLength(HOST, 443, 512)) {
    c.setBufferSizes(512, 512);
  } else {
    Serial.println(F("[gh] MFLN not supported, using 16k rx buffer"));
    c.setBufferSizes(16384, 512);
  }
  if (!c.connect(HOST, 443)) {
    char err[64];
    c.getLastSSLError(err, sizeof(err));
    snprintf(githubLastError, sizeof(githubLastError), "connect: %s", err);
    return false;
  }
  return true;
}

static void sendHeaders(Print& c, const char* method, const char* path, size_t contentLength) {
  c.printf("%s /repos/%s/%s/contents/%s", method, GITHUB_OWNER, GITHUB_REPO, path);
  if (strcmp(method, "GET") == 0) c.printf("?ref=%s", GITHUB_BRANCH);
  c.print(F(" HTTP/1.1\r\nHost: api.github.com\r\n"
            "User-Agent: sat-catcher-esp8266\r\n"
            "Accept: application/vnd.github+json\r\n"
            "X-GitHub-Api-Version: 2022-11-28\r\n"
            "Connection: close\r\n"
            "Authorization: Bearer "));
  c.print(F(GITHUB_TOKEN));
  c.print(F("\r\n"));
  if (contentLength) c.printf("Content-Type: application/json\r\nContent-Length: %u\r\n", (unsigned)contentLength);
  c.print(F("\r\n"));
}

// Reads the status line and skips headers. Returns the HTTP status or -1.
static int readStatus(BearSSL::WiFiClientSecure& c) {
  String line = c.readStringUntil('\n');
  if (!line.startsWith("HTTP/1.")) return -1;
  int code = line.substring(9, 12).toInt();
  while (c.connected() || c.available()) {
    line = c.readStringUntil('\n');
    if (line.length() <= 1) break;  // "\r"
  }
  return code;
}

// Finds the first "sha":"..." in the stream (for contents: the file sha).
static bool scanSha(BearSSL::WiFiClientSecure& c, char* out, size_t cap) {
  static const char pat[] = "\"sha\":\"";
  size_t m = 0;
  unsigned long t0 = millis();
  while ((c.connected() || c.available()) && millis() - t0 < HTTP_TIMEOUT_MS) {
    int ch = c.read();
    if (ch < 0) {
      delay(5);
      continue;
    }
    if (m < sizeof(pat) - 1) {
      m = (ch == pat[m]) ? m + 1 : (ch == pat[0] ? 1 : 0);
      continue;
    }
    // inside the value
    size_t n = 0;
    while (ch >= 0 && ch != '"' && n < cap - 1) {
      out[n++] = (char)ch;
      unsigned long t1 = millis();
      while ((ch = c.read()) < 0 && millis() - t1 < 2000) delay(2);
    }
    out[n] = 0;
    return n > 0;
  }
  return false;
}

static bool fetchSha() {
  BearSSL::WiFiClientSecure c;
  if (!connect(c)) return false;
  sendHeaders(c, "GET", GITHUB_PATH, 0);
  int code = readStatus(c);
  if (code == 404) {
    githubSha[0] = 0;  // the file does not exist yet
    c.stop();
    return true;
  }
  if (code != 200) {
    snprintf(githubLastError, sizeof(githubLastError), "GET sha: HTTP %d", code);
    c.stop();
    return false;
  }
  bool ok = scanSha(c, githubSha, sizeof(githubSha));
  c.stop();
  if (!ok) snprintf(githubLastError, sizeof(githubLastError), "GET sha: not found");
  return ok;
}

static const char B64[] PROGMEM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static size_t b64encode(const uint8_t* in, size_t n, char* out) {
  size_t o = 0;
  for (size_t i = 0; i < n; i += 3) {
    uint32_t v = in[i] << 16;
    if (i + 1 < n) v |= in[i + 1] << 8;
    if (i + 2 < n) v |= in[i + 2];
    out[o++] = pgm_read_byte(&B64[(v >> 18) & 63]);
    out[o++] = pgm_read_byte(&B64[(v >> 12) & 63]);
    out[o++] = i + 1 < n ? pgm_read_byte(&B64[(v >> 6) & 63]) : '=';
    out[o++] = i + 2 < n ? pgm_read_byte(&B64[v & 63]) : '=';
  }
  return o;
}

static int putOnce(File& f, const char* repoPath, const char* message) {
  size_t size = f.size();
  size_t b64len = 4 * ((size + 2) / 3);

  char head[200];
  int hn = snprintf(head, sizeof(head), "{\"message\":\"%s\",\"branch\":\"%s\",%s%s%s\"content\":\"",
                    message, GITHUB_BRANCH, githubSha[0] ? "\"sha\":\"" : "", githubSha,
                    githubSha[0] ? "\"," : "");
  static const char tail[] = "\"}";
  size_t total = hn + b64len + sizeof(tail) - 1;

  BearSSL::WiFiClientSecure c;
  if (!connect(c)) return -2;
  sendHeaders(c, "PUT", repoPath, total);
  c.write((const uint8_t*)head, hn);

  uint8_t in[192];  // multiple of 3
  char out[256];
  f.seek(0);
  while (true) {
    size_t n = f.read(in, sizeof(in));
    if (n == 0) break;
    size_t o = b64encode(in, n, out);
    if (c.write((const uint8_t*)out, o) != o) {
      snprintf(githubLastError, sizeof(githubLastError), "PUT: write failed");
      c.stop();
      return -3;
    }
    yield();
  }
  c.write((const uint8_t*)tail, sizeof(tail) - 1);

  int code = readStatus(c);
  if (code == 200 || code == 201) {
    if (!scanSha(c, githubSha, sizeof(githubSha))) githubSha[0] = 0;
  } else {
    snprintf(githubLastError, sizeof(githubLastError), "PUT: HTTP %d", code);
  }
  c.stop();
  return code;
}

int githubPutFile(const char* localPath, const char* repoPath, const char* message) {
  File f = LittleFS.open(localPath, "r");
  if (!f) {
    snprintf(githubLastError, sizeof(githubLastError), "open %s failed", localPath);
    return -1;
  }
  if (!githubSha[0] && !fetchSha()) {
    f.close();
    return -4;
  }
  int code = putOnce(f, repoPath, message);
  if (code == 409 || code == 422) {
    // stale sha (e.g. the file was edited in the repo) -> refresh and retry
    Serial.printf("[gh] HTTP %d, refreshing sha\n", code);
    if (fetchSha()) code = putOnce(f, repoPath, message);
  }
  f.close();
  if (code == 200 || code == 201) githubLastError[0] = 0;
  return code;
}
