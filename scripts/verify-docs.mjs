// 文档级核对。零输出即通过，非零退出码表示失败。
// 检查结构、链接、关键数字、禁用词、空话。
// 18-selfcheck.md 里的"待定""以后"是被引用的检查项，扫描时排除该文件。
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.cwd(), "docs");
const files = fs.readdirSync(root).filter(f => f.endsWith(".md")).sort();
const problems = [];

const read = f => fs.readFileSync(path.join(root, f), "utf8");
const docs = new Map(files.map(f => [f, read(f)]));

// 1. 文件与章节号对应
const chapter = {
	"01-terms.md": "1", "02-input-formats.md": "2.1", "03-texture-resolver.md": "2.2",
	"04-failure-modes.md": "2.3", "05-normalize.md": "3", "06-spec.md": "4",
	"07-bake.md": "5", "08-postprocess.md": "6", "09-runtime.md": "7", "10-params.md": "8",
	"11-output.md": "9", "12-ui.md": "10", "13-verify.md": "11", "14-budget.md": "12",
	"15-limits.md": "13", "16-milestones.md": "14", "17-appendix.md": "15", "18-selfcheck.md": "16",
};
for (const [file, num] of Object.entries(chapter)) {
	if (!docs.has(file)) { problems.push(`缺少文件 ${file}`); continue; }
	const h1 = docs.get(file).split("\n").find(l => l.startsWith("# ")) ?? "";
	const got = (h1.replace(/^#\s*/, "").match(/^\d+(?:\.\d+)?\.?/) ?? [""])[0].replace(/\.$/, "");
	if (got !== num) problems.push(`${file} 标题章节号 ${got || "(无)"}，应为 ${num}`);
}

// 2. README 索引指得到
const linked = new Set([...docs.get("README.md").matchAll(/\]\(([^)]+\.md)\)/g)].map(m => m[1]));
for (const file of Object.keys(chapter)) if (!linked.has(file)) problems.push(`README 索引缺少 ${file}`);

// 3. 相对链接都能打开
const stripCode = t => t.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
for (const [file, text0] of docs) {
	const text = stripCode(text0);
	for (const m of text.matchAll(/\]\(([^)#:]+\.md)(?:#[^)]*)?\)/g)) {
		const target = path.basename(m[1]);
		if (!docs.has(target)) problems.push(`${file} 里的链接 ${m[1]} 指向不存在的文件`);
	}
}

// 4. 关键数字至少出现两次
const keys = ["22.7", "33.8", "3.721", "6265", "0.944", "0.823"];
const all = [...docs.values()].join("\n");
for (const k of keys) {
	const n = all.split(k).length - 1;
	if (n < 2) problems.push(`关键数字 ${k} 只出现 ${n} 次，至少 2 次`);
}

// 5. 禁用词
const banned = ["cursor-team-kit", "/deslop", "poteto-mode", "Bugbot", "Skywork"];
for (const [file, text] of docs) {
	for (const b of banned) if (text.includes(b)) problems.push(`${file} 含禁用词 ${b}`);
}

// 6. 空话
const empty = ["以后会解决", "TBD", "待定", "先这样", "TODO"];
for (const [file, text] of docs) {
	if (file === "18-selfcheck.md") continue;
	for (const e of empty) if (text.includes(e)) problems.push(`${file} 含空话「${e}」`);
}

// 7. 表格行完整性，每个表头都得有分隔行
for (const [file, text] of docs) {
	const lines = text.split("\n");
	for (let i = 0; i < lines.length - 1; i++) {
		if (lines[i].startsWith("|") && lines[i + 1].startsWith("|")) {
			if (!/^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) continue;
			const cols = lines[i].split("|").length;
			const sep = lines[i + 1].split("|").length;
			if (cols !== sep) problems.push(`${file} 第 ${i + 1} 行表头 ${cols} 列，分隔行 ${sep} 列`);
		}
	}
}

if (problems.length) {
	console.log(problems.join("\n"));
	process.exit(1);
}
