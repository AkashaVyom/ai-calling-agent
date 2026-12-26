import { Bot, Languages, MessageSquareText, Phone, ShoppingBag, UsersRound } from 'lucide-react';
import logo from '../assets/logo.svg';

/* The eclipse from the AkashaVyom Labs website, drawn in code so it is sharp on every screen. */

const TILT = -34;
const TAU = Math.PI * 2;
/** Three tilted orbits. The numbers are the two radii. */
const ORBITS = [
  { a: 338, b: 117, stops: ['#3b7bff', '#dbeafe', '#3b7bff'], width: 1.3, opacity: 0.95 },
  { a: 290, b: 148, stops: ['#5b7fb8', '#2f5fc0', '#5b7fb8'], width: 1, opacity: 0.65 },
  { a: 367, b: 216, stops: ['#8fb3e8', '#2f62d0', '#2a4a86'], width: 1, opacity: 0.6 },
] as const;
const LIGHTS = [
  { orbit: 0, at: 0.163, size: 1.25, seconds: 60 },
  { orbit: 0, at: 0.447, size: 1.25, seconds: 60 },
  { orbit: 1, at: 0.344, size: 0.8, seconds: 80 },
  { orbit: 1, at: 0.078, size: 0.75, seconds: 80 },
  { orbit: 2, at: 0.411, size: 0.8, seconds: 105 },
  { orbit: 2, at: 0.204, size: 0.75, seconds: 105 },
] as const;
const POINTS = [
  { x: -128, y: -218, text: ['Website calls'], icon: Phone, color: '#fb923c' },
  { x: 128, y: -218, text: ['Your team'], icon: UsersRound, color: '#818cf8' },
  { x: -254, y: 0, text: ['AI assistant'], icon: Bot, color: '#a97bf5' },
  { x: 254, y: 0, text: ['Telugu, Hindi,', 'English'], icon: Languages, color: '#a3d929' },
  { x: -128, y: 218, text: ['Order', 'requests'], icon: ShoppingBag, color: '#2dd4bf' },
  { x: 128, y: 218, text: ['Messages'], icon: MessageSquareText, color: '#4f8dff' },
] as const;

/** From the lower left, round the top, to the right. The inner curve is a slightly bigger circle. */
const CRESCENT = 'M-193 55A200.7 200.7 0 0 1 62 -191A206.5 206.5 0 0 0 -193 55Z';

const oval = (a: number, b: number) => `M${a} 0A${a} ${b} 0 1 1 ${-a} 0A${a} ${b} 0 1 1 ${a} 0Z`;

/** The same stars every time, spread without a visible pattern. */
const STARS = Array.from({ length: 130 }, (_, i) => {
  const spread = (n: number) => {
    const v = Math.sin((i + 1) * n) * 43758.5453;
    return v - Math.floor(v);
  };
  return { x: spread(12.9898) * 860 - 430, y: spread(78.233) * 720 - 360, r: 0.45 + spread(37.719) * 0.75, o: 0.25 + spread(4.581) * 0.6 };
});

export function Eclipse() {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <svg className="eclipse" viewBox="-400 -330 800 660" aria-hidden="true">
      <defs>
        <radialGradient id="ec-halo"><stop offset="0.5" stopColor="#1d4dff" stopOpacity="0.75" /><stop offset="0.68" stopColor="#1738c8" stopOpacity="0.28" /><stop offset="1" stopColor="#0a1a66" stopOpacity="0" /></radialGradient>
        <radialGradient id="ec-lit" cx="0.12" cy="0.14" r="0.72"><stop offset="0" stopColor="#2f6bff" /><stop offset="0.35" stopColor="#1740b8" stopOpacity="0.75" /><stop offset="0.75" stopColor="#0a1a4d" stopOpacity="0.2" /><stop offset="1" stopColor="#040817" stopOpacity="0" /></radialGradient>
        <radialGradient id="ec-light"><stop offset="0" stopColor="#fff" /><stop offset="0.13" stopColor="#d7ecff" /><stop offset="0.2" stopColor="#38a0ff" stopOpacity="0.8" /><stop offset="0.55" stopColor="#1670ff" stopOpacity="0.26" /><stop offset="1" stopColor="#1670ff" stopOpacity="0" /></radialGradient>
        {/* Bright at the upper left, fading to a faint rim at the lower right. */}
        <linearGradient id="ec-rim" x1="0.08" y1="0.1" x2="0.9" y2="0.92"><stop offset="0" stopColor="#8cc8ff" /><stop offset="0.26" stopColor="#6fb0ff" /><stop offset="0.44" stopColor="#3f7dff" stopOpacity="0.85" /><stop offset="0.62" stopColor="#3150c8" stopOpacity="0.38" /><stop offset="1" stopColor="#3b4fa8" stopOpacity="0.28" /></linearGradient>
        <linearGradient id="ec-glow" x1="0.08" y1="0.1" x2="0.9" y2="0.92"><stop offset="0" stopColor="#4f94ff" /><stop offset="0.3" stopColor="#2463ff" /><stop offset="0.56" stopColor="#1d46d8" stopOpacity="0.25" /><stop offset="1" stopColor="#1d46d8" stopOpacity="0.06" /></linearGradient>
        <linearGradient id="ec-fade" x1="0.08" y1="0.1" x2="0.72" y2="0.74"><stop offset="0" stopColor="#fff" /><stop offset="0.6" stopColor="#fff" stopOpacity="0" /></linearGradient>
        {ORBITS.map((o, i) => (
          <linearGradient key={i} id={`ec-o${i}`}>{o.stops.map((color, n) => <stop key={n} offset={n / 2} stopColor={color} />)}</linearGradient>
        ))}
        <filter id="ec-blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="16" /></filter>
        <linearGradient id="ec-white" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#7cc0ff" /><stop offset="0.25" stopColor="#e6f6ff" /><stop offset="0.5" stopColor="#fff" /><stop offset="0.75" stopColor="#e6f6ff" /><stop offset="1" stopColor="#7cc0ff" /></linearGradient>
        <filter id="ec-tight" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2" /></filter>
        <filter id="ec-soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="4.5" /></filter>
        {/* Cloud texture on the lit side of the planet. */}
        <filter id="ec-cloud" x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.011 0.026" numOctaves="4" seed="11" />
          <feColorMatrix values="0 0 0 0 0.07  0 0 0 0 0.3  0 0 0 0 1  2.9 0 0 0 -1.15" />
        </filter>
        <clipPath id="ec-planet"><circle r="199" /></clipPath>
        <mask id="ec-side"><circle r="200" fill="url(#ec-fade)" /></mask>
      </defs>

      {STARS.map((s, i) => <circle key={i} cx={s.x} cy={s.y} r={s.r} fill="#dbe7ff" opacity={s.o} />)}
      <circle r="330" cx="-52" cy="-48" fill="url(#ec-halo)" />
      <circle r="201" fill="none" stroke="url(#ec-glow)" strokeWidth="30" filter="url(#ec-blur)" />
      <circle r="200" fill="#030611" />
      <g clipPath="url(#ec-planet)">
        <circle r="200" fill="url(#ec-lit)" opacity="0.75" />
        <g mask="url(#ec-side)"><g transform="rotate(-38)"><rect x="-290" y="-290" width="580" height="580" filter="url(#ec-cloud)" /></g></g>
      </g>
      <circle r="200" fill="none" stroke="url(#ec-glow)" strokeWidth="13" filter="url(#ec-soft)" />
      <circle r="200" fill="none" stroke="url(#ec-rim)" strokeWidth="2.2" />
      {/* The bright edge is a crescent, thick at the upper left and thin at both ends. */}
      <path d={CRESCENT} fill="#2f8bff" filter="url(#ec-soft)" />
      <path d={CRESCENT} fill="#3f9dff" filter="url(#ec-tight)" />
      <path d={CRESCENT} fill="url(#ec-white)" />

      <g transform={`rotate(${TILT})`}>
        <path d={oval(392, 246)} fill="none" stroke="#6f8fc4" strokeWidth="1" strokeDasharray="2.5 5" opacity="0.45" />
        {ORBITS.map((o, i) => <path key={i} d={oval(o.a, o.b)} fill="none" stroke={`url(#ec-o${i})`} strokeWidth={o.width} opacity={o.opacity} />)}
        {LIGHTS.map((light, i) => {
          const { a, b } = ORBITS[light.orbit];
          // SVG motion starts at the path's first point, so each light begins part of the way round.
          return (
            <g key={i} transform={still ? `translate(${a * Math.cos(light.at * TAU)} ${b * Math.sin(light.at * TAU)})` : undefined}>
              <circle r={27 * light.size} fill="url(#ec-light)" />
              {!still && <animateMotion dur={`${light.seconds}s`} begin={`${-light.at * light.seconds}s`} repeatCount="indefinite" path={oval(a, b)} />}
            </g>
          );
        })}
      </g>

      <image href={logo} x="-41" y="-41" width="82" height="82" />
      {POINTS.map(({ x, y, text, icon: Icon, color }) => (
        <g key={x + ':' + y} transform={`translate(${x} ${y})`}>
          <circle r="22" fill="#0c1628" stroke="#4a5c7c" />
          <Icon x={-10.5} y={-10.5} width={21} height={21} color={color} strokeWidth={1.7} />
          <text y="40">{text.map((line, n) => <tspan key={line} x="0" dy={n ? '1.2em' : 0}>{line}</tspan>)}</text>
        </g>
      ))}
    </svg>
  );
}
