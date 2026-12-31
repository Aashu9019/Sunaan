import { Icon as Shared } from '../components/Icon';

const paths: Record<string, string> = {
  volume: 'M4 9.5v5h3.5L12 18V6L7.5 9.5H4Zm12-1a5 5 0 0 1 0 7m2.8-9.8a9 9 0 0 1 0 12.6',
  muted: 'M4 9.5v5h3.5L12 18V6L7.5 9.5H4Zm12 .5 4.5 4.5m0-4.5L16 14.5',
  lyrics: 'M5 6h14M5 11h9M5 16h11M5 21h6',
  mini: 'M4 5h16v14H4zM12.5 12H20v7h-7.5z',
  expand: 'M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7',
  min: 'M6 12h12',
  max: 'M6.5 6.5h11v11h-11z',
  radio: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm-3.5 2.5a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.6 18.4a9 9 0 0 1 0-12.8m12.8 0a9 9 0 0 1 0 12.8',
  after: 'M4 6h16M4 11h9M4 16h6m5-3v7l5-3.5-5-3.5Z',
  calm: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z',
};

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  if (!paths[name]) return <Shared name={name} size={size} />;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}
