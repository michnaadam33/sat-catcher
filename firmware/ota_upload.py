# PlatformIO extra script for `pio run -e ota -t upload`.
#
# The default espota upload passes the password through a shell, which mangles characters
# such as $ * ? in it ("Authenticating...FAIL"). This runs espota.py directly with an argument
# list instead, taking the password from the OTA_PASSWORD environment variable or, if unset,
# from include/secrets.h.
import os
import re
import subprocess

Import("env")  # noqa: F821 (provided by PlatformIO)


def ota_password():
    if os.environ.get("OTA_PASSWORD"):
        return os.environ["OTA_PASSWORD"]
    path = os.path.join(env.subst("$PROJECT_DIR"), "include", "secrets.h")
    with open(path, encoding="utf-8") as f:
        m = re.search(r'#define OTA_PASSWORD "((?:[^"\\]|\\.)*)"', f.read())
    if not m:
        raise SystemExit("OTA_PASSWORD not found in include/secrets.h")
    return m.group(1).encode("utf-8").decode("unicode_escape")


def ota_upload(source, target, env):
    espota = os.path.join(env.PioPlatform().get_package_dir("framework-arduinoespressif8266"), "tools", "espota.py")
    cmd = [env.subst("$PYTHONEXE"), espota, "-i", env.subst("$UPLOAD_PORT"), "-p", "8266",
           "-a", ota_password(), "-f", str(source[0])]
    print(f"Uploading {source[0]} to {env.subst('$UPLOAD_PORT')} over Wi-Fi")
    return subprocess.call(cmd)


env.Replace(UPLOADCMD=ota_upload)
