// Baza și fișierele pentru scripturi: locale, sau cele REALE cu `--remote`.
import fs from 'node:fs'
import { getPlatformProxy } from 'wrangler'
export async function openEnv() {
  if (!process.argv.includes('--remote')) return getPlatformProxy({ configPath: 'wrangler.jsonc' })
  const cfg = JSON.parse(fs.readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, ''))
  for (const b of [...cfg.d1_databases, ...cfg.r2_buckets]) b.remote = true
  delete cfg.pages_build_output_dir
  fs.mkdirSync('.wrangler', { recursive: true })
  fs.writeFileSync('.wrangler/remote.json', JSON.stringify(cfg))
  return getPlatformProxy({ configPath: '.wrangler/remote.json', remoteBindings: true })
}
