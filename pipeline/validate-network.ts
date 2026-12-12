// T1.3 驗證器：network.json 結構門檻（CI 用，違反即 exit 1）
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Gtfs } from './gtfs.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const net = JSON.parse(readFileSync(resolve(ROOT, 'web/public/data/network.json'), 'utf8')) as {
  routes: Array<{ id: string; color: string }>
  stations: Array<{ id: string }>
  platToSta: Record<string, string>
  shapes: Record<string, { pts: [number, number][]; chain: number[]; stops: Record<string, number> }>
  shapeRoute: Record<string, string>
  defaults: Record<string, string>
  meta: { warnings: string[] }
}

const errors: string[] = []
const ok = (c: boolean, m: string) => {
  if (!c) errors.push(m)
}

// ---- 上游對照：門檻不寫死數字，改問「GTFS 有的，network.json 是不是都有」----
// 寫死等值（原 routes===29、shapes===257）一遇 MTA 增刪就停擺——shapes 自 257 變 261
// 害每日更新從 10/29 停到 12/12；放寬成範圍則擋不住自己靜默漏掉資料。對照上游兩者都解決：
// MTA 增刪路線照樣通過，我們漏掉或多出則指名道姓擋下。
const zipPath = resolve(ROOT, 'pipeline/raw/gtfs_subway.zip')
if (!existsSync(zipPath)) {
  console.log('❌ 找不到 pipeline/raw/gtfs_subway.zip —— 請先跑 pipeline/spike-static.ts')
  process.exit(1)
}
const gtfs = new Gtfs(zipPath)
const upRoutes = new Set(gtfs.records('routes.txt').map((r) => r.route_id))
const upStations = new Set(
  gtfs
    .records('stops.txt')
    .filter((s) => s.location_type === '1')
    .map((s) => s.stop_id),
)
const upShapes = new Set<string>()
gtfs.eachLineFast('shapes.txt', (fields, header) => {
  const id = fields[header.indexOf('shape_id')]
  if (id) upShapes.add(id)
})
// 壓艙：zip 本身壞掉時上下游同時為空，對照會假性通過
ok(
  upRoutes.size >= 20 && upStations.size >= 400 && upShapes.size >= 150,
  `GTFS 來源異常（routes ${upRoutes.size}／母站 ${upStations.size}／shapes ${upShapes.size}）`,
)
const sameAsUpstream = (up: Set<string>, got: Set<string>, what: string) => {
  const miss = [...up].filter((x) => !got.has(x))
  const extra = [...got].filter((x) => !up.has(x))
  ok(miss.length === 0, `${what}：GTFS 有、network.json 漏了 ${miss.length} 個 → ${miss.slice(0, 8).join(', ')}`)
  ok(extra.length === 0, `${what}：network.json 多出 GTFS 沒有的 ${extra.length} 個 → ${extra.slice(0, 8).join(', ')}`)
}
const nShapes = Object.keys(net.shapes).length
sameAsUpstream(upRoutes, new Set(net.routes.map((r) => r.id)), 'routes')
sameAsUpstream(upStations, new Set(net.stations.map((s) => s.id)), '母站')
sameAsUpstream(upShapes, new Set(Object.keys(net.shapes)), 'shapes')
ok(net.routes.every((r) => /^#[0-9A-Fa-f]{6}$/.test(r.color)), '有路線色票非 #RRGGBB')

const staSet = new Set(net.stations.map((s) => s.id))
const orphan = Object.values(net.platToSta).filter((p) => !staSet.has(p)).length
ok(orphan === 0, `${orphan} 個月台的母站不存在`)

let badChain = 0
let badKm = 0
let emptyStops = 0
for (const [id, s] of Object.entries(net.shapes)) {
  ok(s.pts.length === s.chain.length, `${id} pts/chain 長度不符`)
  for (let i = 1; i < s.chain.length; i++)
    if (s.chain[i] < s.chain[i - 1]) {
      badChain++
      break
    }
  const kms = Object.values(s.stops)
  if (!kms.length) emptyStops++
  const sorted = [...kms].sort((a, b) => a - b)
  if (kms.some((v, i) => v !== sorted[i])) badKm++ // stops 物件插入序＝停靠序
}
ok(badChain === 0, `${badChain} 個 shape chain 非遞增`)
ok(badKm === 0, `${badKm} 個 shape stopKm 非單調`)
ok(emptyStops === 0, `${emptyStops} 個 shape 無停靠投影`)

// defaults：每條「有 shape 的」route 雙向皆有底。
// 不以 net.routes 為準——MTA 若列出一條無班次（因而無 shape）的路線，那條不會有任何列車
// 引用它的預設變體，缺了無害；拿它當必要條件只會讓每日更新平白停擺。
// 路線整條靜默消失則由上面的 routes/shapes 上游對照擋下，不靠這裡。
const routeIds = new Set(Object.values(net.shapeRoute))
const missing = [...routeIds].flatMap((r) => (['N', 'S'] as const).map((d) => `${r}|${d}`)).filter((k) => !net.defaults[k])
ok(missing.length === 0, `defaults 缺: ${missing.join(', ') || '無'}`)

console.log('=== validate-network ===')
if (errors.length) {
  for (const e of errors) console.log('❌ ' + e)
  process.exitCode = 1
} else {
  console.log(
    `✅ 全數通過（routes ${net.routes.length}／母站 ${net.stations.length}／shapes ${nShapes}／defaults ${Object.keys(net.defaults).length}／警告 ${net.meta.warnings.length}，皆與 GTFS 上游一致）`,
  )
}
