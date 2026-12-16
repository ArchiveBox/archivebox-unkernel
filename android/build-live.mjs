import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

// Pin the same SDK source and binaries as the measured WasmDroid release.
// The prepared phone and system image live on the runtime host because
// GitHub Pages limits individual file size.
const revision = 'e1f86ae0c281c4096c0d0b0b283958580a28d1b4';
const sourceSHA = 'b881da1f4e6f27155e24f0add2d06ce946c35f4f2ab8569ce818bad9e3dd7191';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export async function buildLive(root, output, idroid) {
  const live = path.join(output, 'android');
  const cache = path.join(root, '.cache/live');
  await fs.mkdir(live, {recursive: true});
  await fs.mkdir(cache, {recursive: true});
  // Preserve the matched Android RAM and data snapshots. Ship only the
  // small signed APK from the main branch release alongside the launcher.
  const release = await fetch('https://api.github.com/repos/ArchiveBox/android-archivebox/releases/latest', {
    headers: process.env.GH_TOKEN ? {Authorization: `Bearer ${process.env.GH_TOKEN}`} : {},
  });
  if (!release.ok) throw Error(`Android release: HTTP ${release.status}`);
  const {tag_name: tag, assets} = await release.json();
  const apk = assets.find(asset => asset.name === 'ArchiveBox-Android.apk');
  if (!/^v[0-9.]+$/.test(tag) || !/^sha256:[a-f0-9]{64}$/.test(apk?.digest)) throw Error('Missing Android release or APK digest');
  const sha = apk.digest.slice(7);
  const file = `ArchiveBox-Android-${tag}.apk`;
  const cached = path.join(cache, file);
  let binary = await fs.readFile(cached).catch(() => null);
  if (!binary || sha256(binary) !== sha) {
    const response = await fetch(apk.browser_download_url);
    if (!response.ok) throw Error(`Android app: HTTP ${response.status}`);
    binary = Buffer.from(await response.arrayBuffer());
    if (sha256(binary) !== sha) throw Error('Android APK checksum mismatch');
    await fs.writeFile(cached, binary);
  }
  await fs.copyFile(cached, path.join(live, file));
  const profile = JSON.parse(await fs.readFile(path.join(root, 'android/profile.json')));
  profile.apk = {file, size: apk.size, sha256: sha, version: tag.slice(1)};
  await fs.writeFile(path.join(live, 'profile.json'), JSON.stringify(profile, null, 2));
  const archive = path.join(cache, 'wasmdroid-source.tar.gz');
  let bytes = await fs.readFile(archive).catch(() => null);
  if (!bytes || sha256(bytes) !== sourceSHA) {
    const response = await fetch(`https://codeload.github.com/Aditya1404Sal/unkernel/tar.gz/${revision}`);
    if (!response.ok) throw new Error(`WasmDroid source: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (sha256(bytes) !== sourceSHA) throw new Error('WasmDroid source checksum mismatch');
    await fs.writeFile(archive, bytes);
  }
  execFileSync('tar', ['-xzf', archive, '-C', cache]);
  const source = path.join(cache, `unkernel-${revision}`);
  // esbuild bundles each worker separately. Resolve the nested CPU worker
  // relative to the emitted worker instead of the upstream TypeScript file.
  const cpu = path.join(source, 'js/web/cpu.ts');
  await fs.writeFile(cpu, (await fs.readFile(cpu, 'utf8')).replace('"./web-cpu-entry.ts"', '"./cpu-worker.js"'));
  for (const [entry, name] of [
    ...(idroid ? [[path.join(root, 'apple/worker.js'), '../ios/worker.js']] : []),
    [path.join(root, 'android/android.js'), 'android.js'],
    [path.join(root, 'android/worker.js'), 'android-worker.js'],
    [path.join(source, 'js/web/web-cpu-entry.ts'), 'cpu-worker.js'],
  ]) execFileSync('npx', ['--yes', 'esbuild@0.27.0', entry, '--bundle', '--format=esm', '--platform=browser', '--minify',
    `--alias:@wasmdroid=${source}`, `--outfile=${path.join(live, name)}`], {stdio: 'inherit'});
  await fs.copyFile(path.join(source, 'LICENSE-MIT'), path.join(live, 'WasmDroid-SDK-LICENSE'));
}
