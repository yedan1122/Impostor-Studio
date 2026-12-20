// 零依赖静态服务器。cd 到项目根跑：node scripts/serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const root = process.cwd();
const port = Number(process.argv[2] ?? 5178);

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.ts': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.glb': 'model/gltf-binary',
	'.gltf': 'model/gltf+json',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.jpg': 'image/jpeg',
	'.css': 'text/css; charset=utf-8',
	'.wasm': 'application/wasm',
};

http.createServer((req, res) => {
	const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
	const rel = url === '/' ? '/index.html' : url;
	const file = path.join(root, rel);
	if (!file.startsWith(root)) { res.writeHead(403).end('forbidden'); return; }
	const ext = path.extname(file);
	fs.readFile(file, (err, data) => {
		if (err) { res.writeHead(404).end('not found'); return; }
		// 浏览器不认 TypeScript，用 Node 自带的剥类型就地转换，构建步骤为零
		if (ext === '.ts') {
			try {
				const js = stripTypeScriptTypes(data.toString('utf8'));
				res.writeHead(200, { 'content-type': MIME['.ts'], 'cache-control': 'no-store' });
				res.end(js);
			} catch (e) {
				res.writeHead(500).end(`strip failed: ${e.message}`);
			}
			return;
		}
		// 本地开发服务器：一律不缓存，免得改完代码还要手动强刷
		res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' });
		res.end(data);
	});
}).listen(port, '127.0.0.1', () => console.log(`serve ${root} on http://127.0.0.1:${port}`));
