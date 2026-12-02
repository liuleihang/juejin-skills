// 掘金沸点发布：文本（可选话题/图片）→ 预览确认闸门 → POST short_msg/publish
// 2026-12-02 社区抓包核实接口；链接格式 https://juejin.cn/pin/{msg_id}（用户实测确认）
// 用法：
//   node scripts/publish-pin.mjs "内容"                          # 默认止步预览，不发写请求
//   node scripts/publish-pin.mjs "内容" --yes                    # 确认后公开发布
//   node scripts/publish-pin.mjs "内容" --topic 6824710202655244301 --yes
//   node scripts/publish-pin.mjs "内容" --image ./a.png --yes
//   node scripts/publish-pin.mjs "内容" --dry-run                # 只打印请求体，不联网
//   node scripts/publish-pin.mjs ./note.md --yes                 # 从 md/txt 读正文（剥离 frontmatter）
import fs from 'node:fs';
import path from 'node:path';
import { api, loadCookies, cookiesToHeader, ENDPOINTS, CFG } from './config.mjs';
import { uploadOne } from './upload-images.mjs';
import { parseFrontmatter } from './frontmatter.mjs';
import { isMain } from './is-main.mjs';

function parseArgs(argv) {
  const a = { images: [] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--yes') a.yes = true;
    else if (x === '--dry-run') a.dryRun = true;
    else if (x === '--content') a.content = argv[++i];
    else if (x === '--topic') a.topic = argv[++i];
    else if (x === '--image') a.images.push(argv[++i]);
    else if (x === '--sync-to-org') a.syncToOrg = true;
    else if (!x.startsWith('-')) a.positional = x;
    else throw new Error(`未知参数：${x}`);
  }
  return a;
}

// 文本来源：--content > 位置参数；位置参数若是 md/txt 文件则读正文并剥离 frontmatter
function resolveText(a) {
  if (a.content) return a.content.trim();
  if (!a.positional) return '';
  const p = path.resolve(a.positional);
  if (fs.existsSync(p) && fs.statSync(p).isFile() && /\.(md|markdown|txt)$/i.test(p)) {
    const raw = fs.readFileSync(p, 'utf8');
    return (/\.(md|markdown)$/i.test(p) ? parseFrontmatter(raw).body : raw).trim();
  }
  return a.positional.trim();
}

function validate(text, a) {
  const min = CFG.pin.minLength;
  const max = CFG.pin.maxLength;
  if (!text) throw new Error('沸点内容为空');
  if (text.length < min) throw new Error(`内容过少（${text.length} 字 < ${min}），掘金会返回 err_no=2002`);
  if (text.length > max) throw new Error(`内容超过 ${max} 字上限（当前 ${text.length} 字），请精简后重试`);
  if (a.topic && !/^\d+$/.test(String(a.topic))) throw new Error(`--topic 必须是纯数字 id，收到：${a.topic}`);
  for (const im of a.images) {
    const abs = path.resolve(im);
    const ext = path.extname(abs).toLowerCase();
    if (!CFG.imageUpload.allowedExt.includes(ext)) throw new Error(`图片扩展名不支持：${im}`);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`图片不存在：${im}`);
    if (fs.statSync(abs).size > CFG.imageUpload.maxSizeMb * 1024 * 1024) throw new Error(`图片超过 ${CFG.imageUpload.maxSizeMb}MiB：${im}`);
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const text = resolveText(a);
  validate(text, a);
  console.log(`[pin] 内容（${text.length} 字）：\n${text}`);
  if (a.topic) console.log(`[pin] 话题 topic_id：${a.topic}`);
  if (a.images.length) console.log(`[pin] 本地图片：${a.images.join('、')}`);

  const body = {
    content: text,
    sync_to_org: a.syncToOrg === true,
    pic_list: a.images.map((p) => `<上传到图床: ${p}>`), // dry-run 占位；真实发布时替换为 CDN URL
  };
  if (a.topic) body.topic_id = String(a.topic);

  if (a.dryRun) {
    console.log('[pin] --dry-run：以下为将提交的请求体（图片为占位，未发起网络请求）：');
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  // 公开发布不可逆且无草稿态：默认止步，只有 --yes 才写；Agent 须先把预览转述给用户获确认
  if (!a.yes) {
    console.log('[pin] 已止步，未发布。沸点公开发布且不可撤回；确认内容无误后追加 --yes 重跑。');
    return;
  }

  const cookies = loadCookies();
  if (!cookies.length) throw new Error('未找到会话，请先运行：node scripts/login.mjs');
  const cookie = cookiesToHeader(cookies);

  if (a.images.length) {
    body.pic_list = [];
    for (const im of a.images) {
      const url = await uploadOne(path.resolve(im), cookie); // 复用 F1 ImageX 三段式
      body.pic_list.push(url);
      console.log(`[pin] ✓ 图片已上传：${url}`);
    }
  }

  const r = await api(ENDPOINTS.shortMsgPublish, { method: 'POST', body, cookie });
  if (!r || r.err_no !== 0) {
    console.error(`[pin] 发布失败：err_no=${r && r.err_no} err_msg=${r && r.err_msg}`);
    process.exit(2);
  }
  const id = (r.data && (r.data.msg_id || r.data.id)) || '';
  console.log(`[pin] 🎉 发布成功：msg_id=${id}`);
  console.log(`[pin] https://juejin.cn/pin/${id}`);
}

if (isMain(import.meta.url)) {
  main().catch((e) => { console.error('[pin] 失败：', e.message); process.exit(1); });
}
