import { useEffect, useRef } from 'react';

interface FireworksCelebrationProps {
  /** Incrementing counter to launch a fresh fireworks show; 0 disables */
  triggerKey: number;
  /** Optional score out of 10 to scale finale intensity */
  score?: number | null;
}

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  targetY: number;
  color: string;
  trail: Array<{ x: number; y: number }>;
  pattern: 'chrysanthemum' | 'ring' | 'double' | 'willow';
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  size: number;
  alpha: number;
  decay: number;
  gravity: number;
  drag: number;
  twinkle: boolean;
  prevX: number;
  prevY: number;
}

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  color: string;
  rotation: number;
  vRot: number;
  tilt: number;
  vTilt: number;
  alpha: number;
}

const CELEBRATION_COLORS = [
  '#f2c14e', // warm brand gold
  '#34d399', // vibrant emerald
  '#fb7185', // festive coral rose
  '#38bdf8', // sky cyan
  '#fb923c', // warm tangerine
  '#a78bfa', // bright lavender
  '#fde047', // golden spark
  '#4ade80', // spring green
];

function pickColor(exclude?: string): string {
  const pool = exclude ? CELEBRATION_COLORS.filter((c) => c !== exclude) : CELEBRATION_COLORS;
  return pool[Math.floor(Math.random() * pool.length)];
}

export function FireworksCelebration({ triggerKey, score }: FireworksCelebrationProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (triggerKey <= 0) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const isHighScore = typeof score === 'number' && score >= 8;
    const rockets: Rocket[] = [];
    const sparks: Spark[] = [];
    const confetti: ConfettiPiece[] = [];
    const timers: number[] = [];
    let rafId = 0;
    let stopped = false;

    const spawnBurst = (
      x: number,
      y: number,
      primaryColor: string,
      pattern: Rocket['pattern'],
    ) => {
      const secondaryColor = pickColor(primaryColor);
      const count = prefersReducedMotion
        ? 18
        : pattern === 'double'
          ? 74
          : pattern === 'willow'
            ? 56
            : 60;

      for (let i = 0; i < count; i++) {
        const angle =
          pattern === 'ring'
            ? (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.08
            : Math.random() * Math.PI * 2;

        let speed = 2.2 + Math.random() * 4.8;
        if (pattern === 'ring') {
          speed = 3.8 + (Math.random() - 0.5) * 0.5;
        } else if (pattern === 'double') {
          speed = i < count * 0.55 ? 4.4 + Math.random() * 1.8 : 2.1 + Math.random() * 1.1;
        } else if (pattern === 'willow') {
          speed = 1.6 + Math.random() * 3.8;
        }

        const useSecondary = pattern === 'double' ? i >= count * 0.55 : Math.random() < 0.35;
        const color = useSecondary ? secondaryColor : primaryColor;

        sparks.push({
          x,
          y,
          prevX: x,
          prevY: y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - (pattern === 'willow' ? 0.6 : 0.2),
          color,
          size: pattern === 'willow' ? 2.2 : 1.9 + Math.random() * 1.8,
          alpha: 1,
          decay: pattern === 'willow' ? 0.011 + Math.random() * 0.008 : 0.015 + Math.random() * 0.012,
          gravity: pattern === 'willow' ? 0.11 : 0.075,
          drag: pattern === 'willow' ? 0.968 : 0.962,
          twinkle: Math.random() < 0.45,
        });
      }

      // Flash glow center spark
      for (let i = 0; i < 6; i++) {
        sparks.push({
          x,
          y,
          prevX: x,
          prevY: y,
          vx: (Math.random() - 0.5) * 1.4,
          vy: (Math.random() - 0.5) * 1.4,
          color: '#fffbeb',
          size: 3.4 + Math.random() * 2,
          alpha: 0.95,
          decay: 0.06,
          gravity: 0.01,
          drag: 0.92,
          twinkle: false,
        });
      }
    };

    const spawnConfettiSalvo = (count: number) => {
      if (prefersReducedMotion) return;
      for (let i = 0; i < count; i++) {
        const fromLeft = i % 2 === 0;
        const startX = fromLeft
          ? width * (0.08 + Math.random() * 0.22)
          : width * (0.7 + Math.random() * 0.22);
        const startY = height * (0.12 + Math.random() * 0.2);
        confetti.push({
          x: startX,
          y: startY,
          vx: (fromLeft ? 1 : -1) * (1.2 + Math.random() * 3.2) + (Math.random() - 0.5) * 1.5,
          vy: -3.2 - Math.random() * 3.8,
          w: 6 + Math.random() * 5,
          h: 3.5 + Math.random() * 3.5,
          color: pickColor(),
          rotation: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.22,
          tilt: Math.random() * Math.PI,
          vTilt: 0.12 + Math.random() * 0.15,
          alpha: 1,
        });
      }
    };

    const launchRocket = (
      xRatio: number,
      targetYRatio: number,
      pattern: Rocket['pattern'],
      color?: string,
    ) => {
      const startX = width * Math.max(0.1, Math.min(0.9, xRatio));
      const targetY = height * Math.max(0.14, Math.min(0.46, targetYRatio));
      if (prefersReducedMotion) {
        spawnBurst(startX, targetY, color || pickColor(), pattern);
        return;
      }
      const dx = (Math.random() - 0.5) * 1.6;
      const travelDist = height * 0.96 - targetY;
      const speedY = -Math.max(9.5, Math.min(15.5, travelDist / 34));
      rockets.push({
        x: startX,
        y: height + 8,
        vx: dx,
        vy: speedY,
        targetY,
        color: color || pickColor(),
        trail: [],
        pattern,
      });
    };

    // Choreographed multi-wave firework schedule
    const schedule: Array<{
      delayMs: number;
      x: number;
      y: number;
      pattern: Rocket['pattern'];
      color?: string;
    }> = [
      { delayMs: 40, x: 0.24, y: 0.28, pattern: 'chrysanthemum', color: '#f2c14e' },
      { delayMs: 140, x: 0.76, y: 0.25, pattern: 'double', color: '#34d399' },
      { delayMs: 520, x: 0.5, y: 0.2, pattern: 'ring', color: '#fb7185' },
      { delayMs: 920, x: 0.34, y: 0.32, pattern: 'willow', color: '#38bdf8' },
      { delayMs: 1280, x: 0.68, y: 0.28, pattern: 'chrysanthemum', color: '#fb923c' },
      { delayMs: 1750, x: 0.48, y: 0.22, pattern: 'double', color: '#f2c14e' },
    ];

    if (isHighScore) {
      schedule.push(
        { delayMs: 2150, x: 0.2, y: 0.26, pattern: 'ring', color: '#a78bfa' },
        { delayMs: 2280, x: 0.8, y: 0.26, pattern: 'ring', color: '#4ade80' },
        { delayMs: 2520, x: 0.5, y: 0.18, pattern: 'double', color: '#fde047' },
      );
    }

    for (const item of schedule) {
      const id = window.setTimeout(() => {
        if (!stopped) {
          launchRocket(item.x, item.y, item.pattern, item.color);
        }
      }, item.delayMs);
      timers.push(id);
    }

    // Immediate cheerful confetti burst + second celebratory wave
    spawnConfettiSalvo(isHighScore ? 46 : 32);
    timers.push(
      window.setTimeout(() => {
        if (!stopped) spawnConfettiSalvo(isHighScore ? 38 : 22);
      }, 1150),
    );

    const maxEndTime = performance.now() + (isHighScore ? 5600 : 4600);

    const frame = (now: number) => {
      if (stopped) return;

      ctx.clearRect(0, 0, width, height);

      // Update & draw ascending rockets
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.trail.push({ x: r.x, y: r.y });
        if (r.trail.length > 7) r.trail.shift();

        r.x += r.vx;
        r.y += r.vy;
        r.vy *= 0.985;

        // Draw glowing tail
        for (let t = 0; t < r.trail.length; t++) {
          const pt = r.trail[t];
          const frac = (t + 1) / r.trail.length;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 1.5 + frac * 1.8, 0, Math.PI * 2);
          ctx.fillStyle = r.color;
          ctx.globalAlpha = frac * 0.7;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(r.x, r.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = '#fffbeb';
        ctx.globalAlpha = 0.95;
        ctx.fill();

        if (r.y <= r.targetY || r.vy >= -1.2) {
          spawnBurst(r.x, r.y, r.color, r.pattern);
          rockets.splice(i, 1);
        }
      }

      // Update & draw firework sparks
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.prevX = s.x;
        s.prevY = s.y;
        s.vx *= s.drag;
        s.vy = s.vy * s.drag + s.gravity;
        s.x += s.vx;
        s.y += s.vy;
        s.alpha -= s.decay;

        if (s.alpha <= 0.02) {
          sparks.splice(i, 1);
          continue;
        }

        const flicker = s.twinkle ? 0.55 + Math.random() * 0.45 : 1;
        ctx.globalAlpha = Math.max(0, s.alpha * flicker);
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.size;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(s.prevX, s.prevY);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * 0.65, 0, Math.PI * 2);
        ctx.fillStyle = s.color;
        ctx.fill();
      }

      // Update & draw fluttering confetti ribbons
      for (let i = confetti.length - 1; i >= 0; i--) {
        const c = confetti[i];
        c.vx *= 0.99;
        c.vy += 0.085;
        c.x += c.vx + Math.sin(c.tilt) * 0.65;
        c.y += c.vy;
        c.rotation += c.vRot;
        c.tilt += c.vTilt;
        if (c.y > height * 0.72) {
          c.alpha -= 0.018;
        }

        if (c.alpha <= 0.02 || c.y > height + 30) {
          confetti.splice(i, 1);
          continue;
        }

        ctx.save();
        ctx.globalAlpha = Math.max(0, c.alpha);
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rotation);
        const scaleY = Math.cos(c.tilt);
        ctx.scale(1, Math.max(0.22, Math.abs(scaleY)));
        ctx.fillStyle = c.color;
        ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
        ctx.restore();
      }

      ctx.globalAlpha = 1;

      const hasPendingWork =
        rockets.length > 0 || sparks.length > 0 || confetti.length > 0 || now < maxEndTime;

      if (hasPendingWork) {
        rafId = window.requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, width, height);
      }
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      stopped = true;
      window.removeEventListener('resize', resize);
      timers.forEach((id) => window.clearTimeout(id));
      if (rafId) window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, width, height);
    };
  }, [triggerKey, score]);

  if (triggerKey <= 0) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="no-print fixed inset-0 z-50 pointer-events-none"
    />
  );
}
