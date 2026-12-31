import { Icon } from './Icon';

const LATEST = 'https://github.com/Aashu9019/Sunaan/releases/latest/download/';
const agent = navigator.userAgent;
const APPS = [
  { label: 'Android app', file: 'Sunaan.apk', fits: /Android/.test(agent) },
  { label: 'Windows app', file: 'Sunaan-Setup.exe', fits: /Windows/.test(agent) },
];

// The apps get songs themselves and need no key, so offer the one for this device, or both when unsure.
// iPhones can't install either.
export function GetApp() {
  if (/iPhone|iPad|iPod/.test(agent)) return null;
  const mine = APPS.filter((a) => a.fits);
  return (
    <div className="get-app">
      {(mine.length ? mine : APPS).map((a) => (
        <a key={a.file} className="glass-btn pill" href={LATEST + a.file}>
          <Icon name="down" size={18} /> {a.label}
        </a>
      ))}
    </div>
  );
}
