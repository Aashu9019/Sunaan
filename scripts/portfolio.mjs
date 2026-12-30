// Builds the website for aashutoshbhattarai.com.np/sunaan and copies it into the portfolio repo.
//   npm run portfolio -- "C:/path/to/portfolio"
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const portfolio = process.argv[2];
if (!portfolio || !fs.existsSync(path.join(portfolio, 'wrangler.jsonc'))) {
  console.error('Give the portfolio folder: npm run portfolio -- "C:/path/to/portfolio"');
  process.exit(1);
}
const out = path.join(portfolio, 'sunaan');
execSync('npx tsc -b && npx vite build --base=/sunaan/ --outDir=dist-portfolio --emptyOutDir', {
  cwd: web,
  stdio: 'inherit',
  // Best first. The last one is used until another answers.
  env: { ...process.env, VITE_SERVERS: 'https://sunaan-api.aashutoshbhattarai.com.np,https://groove-0flt.onrender.com' },
});
fs.rmSync(out, { recursive: true, force: true }); // only ever holds this build
fs.cpSync(path.join(web, 'dist-portfolio'), out, { recursive: true });
fs.rmSync(path.join(web, 'dist-portfolio'), { recursive: true, force: true });
console.log(`copied to ${out}`);
