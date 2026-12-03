// Twinkling starfield behind the page, with an occasional shooting star.
// Respects prefers-reduced-motion (then it is drawn once, without animation).

const STAR_AREA_PX = 4200; // one star per this many CSS pixels²
const TINTS = { blue: '170,220,255', warm: '255,220,170', white: '255,255,255' };

function randomStar(w, h) {
  const big = Math.random() < 0.06;
  const tint = Math.random() < 0.15 ? TINTS.blue : Math.random() < 0.05 ? TINTS.warm : TINTS.white;
  return {
    x: Math.random() * w,
    y: Math.random() * h,
    r: big ? 1.4 + Math.random() * 0.8 : 0.3 + Math.random() * 0.9,
    alpha: 0.35 + Math.random() * 0.65,
    speed: 0.4 + Math.random() * 1.6,
    phase: Math.random() * 2 * Math.PI,
    tint,
  };
}

export function starfield(canvas) {
  const ctx = canvas?.getContext?.('2d');
  if (!ctx) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let stars = [];
  let w = 0;
  let h = 0;
  let shooting = null;

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = Array.from({ length: Math.round((w * h) / STAR_AREA_PX) }, () => randomStar(w, h));
  };

  const drawShootingStar = () => {
    if (!shooting && Math.random() < 0.0015) shooting = { x: Math.random() * w * 0.8, y: Math.random() * h * 0.4, age: 0 };
    if (!shooting) return;
    const LIFE = 45;
    const LEN = 90;
    shooting.age += 1;
    const x = shooting.x + shooting.age * 9;
    const y = shooting.y + shooting.age * 3.5;
    const g = ctx.createLinearGradient(x - LEN, y - LEN * 0.39, x, y);
    g.addColorStop(0, 'rgba(125,240,255,0)');
    g.addColorStop(1, `rgba(220,250,255,${Math.max(0, 1 - shooting.age / LIFE)})`);
    ctx.strokeStyle = g;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x - LEN, y - LEN * 0.39);
    ctx.lineTo(x, y);
    ctx.stroke();
    if (shooting.age > LIFE) shooting = null;
  };

  const frame = (t) => {
    ctx.clearRect(0, 0, w, h);
    for (const s of stars) {
      const a = still ? s.alpha : s.alpha * (0.65 + 0.35 * Math.sin((t / 1000) * s.speed + s.phase));
      ctx.fillStyle = `rgba(${s.tint},${a})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, 2 * Math.PI);
      ctx.fill();
    }
    if (still) return;
    drawShootingStar();
    requestAnimationFrame(frame);
  };

  resize();
  addEventListener('resize', () => {
    resize();
    if (still) frame(0);
  });
  requestAnimationFrame(frame);
}
