/**
 * Gera os ícones PNG do PWA em public/icons/ a partir do mesmo desenho de public/icon.svg.
 * Rodar só quando o ícone mudar: `pnpm tsx scripts/generate-icons.tsx` (os PNGs são versionados).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { ImageResponse } from 'next/og';

// Concreto: chão escuro e o "f" em tinta (o mesmo desenho do public/icon.svg)
const BRAND = '#141411';
const INK = '#efebe1';
// a barra do "f" no amarelo do Concreto (o mesmo do + e da régua do mês)
const ACCENT = '#f2c230';

/** "f" da marca; `scale` = fração do lado ocupada pelo desenho (maskable precisa de margem de segurança). */
function Icon({ size, rounded, scale }: { size: number; rounded: boolean; scale: number }) {
  const s = (size * scale) / 64;
  return (
    <div
      style={{
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: BRAND,
        borderRadius: rounded ? size * 0.14 : 0,
      }}
    >
      <svg width={64 * s} height={64 * s} viewBox="0 0 64 64">
        {/* 2 unidades à direita: o "f" ocupa 16–44 e fica no centro do quadrado */}
        <g transform="translate(2 0)">
          <path d="M24 52V20c0-6 3.8-9 10-9h8v8h-5c-2.2 0-3 .9-3 3v30z" fill={INK} />
          <path d="M16 26h28v8H16z" fill={ACCENT} />
        </g>
      </svg>
    </div>
  );
}

const targets = [
  { file: 'icon-192.png', size: 192, rounded: true, scale: 1 },
  { file: 'icon-512.png', size: 512, rounded: true, scale: 1 },
  { file: 'maskable-512.png', size: 512, rounded: false, scale: 0.7 },
  { file: 'apple-touch-icon.png', size: 180, rounded: false, scale: 0.9 },
];

mkdirSync('public/icons', { recursive: true });
for (const t of targets) {
  const res = new ImageResponse(<Icon size={t.size} rounded={t.rounded} scale={t.scale} />, {
    width: t.size,
    height: t.size,
  });
  writeFileSync(`public/icons/${t.file}`, Buffer.from(await res.arrayBuffer()));
  console.log(`public/icons/${t.file}`);
}
