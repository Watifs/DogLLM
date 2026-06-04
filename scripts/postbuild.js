// Post-build: copy the user-facing, launchable artifacts from dist/ up to the
// project root so the latest build is always sitting right there. Old copies of
// previous versions are pruned from the root first.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');

if (!fs.existsSync(dist)) {
  console.log('[postbuild] no dist/ folder — nothing to copy.');
  process.exit(0);
}

// Artifacts a user can actually open/launch (skip blockmaps, latest.yml, etc.)
const isLaunchable = (f) =>
  /\.(exe|zip|dmg|appimage)$/i.test(f) && !/\.blockmap$/i.test(f);

// Remove stale launchable files previously copied to the root.
for (const f of fs.readdirSync(root)) {
  if (isLaunchable(f) && fs.statSync(path.join(root, f)).isFile()) {
    fs.rmSync(path.join(root, f), { force: true });
  }
}

let copied = 0;
for (const f of fs.readdirSync(dist)) {
  if (!isLaunchable(f)) continue;
  fs.copyFileSync(path.join(dist, f), path.join(root, f));
  const mb = (fs.statSync(path.join(dist, f)).size / 1024 / 1024).toFixed(1);
  console.log(`[postbuild] copied ${f} (${mb} MB) -> project root`);
  copied++;
}
console.log(`[postbuild] done — ${copied} launchable artifact(s) in the project root.`);
