// 回执：引擎扩展写、网页读。网页只能读，不能推断。
export interface Receipt {
	installId: string;
	packageHash: string;
	adapterVersion: string;
	engine: { version: string; pipeline: string; platform: string };
	asset?: { assetId: string; contentHash: string };
	status: 'installed' | 'loaded' | 'imported' | 'ready' | 'error';
	error?: string;
	at: string;
	seq: number;
}

export interface ReceiptExpectation {
	installId: string;
	packageHash: string;
	assetId?: string;
	assetHash?: string;
}

export type ReceiptVerdict = { ok: true; status: Receipt['status'] } | { ok: false; reason: string };

/** 回执必须匹配本次安装（以及本次资产）。旧的成功记录不能冒充新任务。 */
export function judgeReceipt(raw: unknown, expect: ReceiptExpectation): ReceiptVerdict {
	if (!raw || typeof raw !== 'object') return { ok: false, reason: '回执不是对象' };
	const r = raw as Partial<Receipt>;
	if (typeof r.seq !== 'number' || typeof r.at !== 'string') return { ok: false, reason: '回执缺 seq / at' };
	if (r.installId !== expect.installId) return { ok: false, reason: `installId 不匹配（回执 ${r.installId}）` };
	if (r.packageHash !== expect.packageHash) return { ok: false, reason: 'packageHash 不匹配，回执来自旧版本' };
	if (expect.assetId && r.asset?.assetId !== expect.assetId) return { ok: false, reason: 'assetId 不匹配' };
	if (expect.assetHash && r.asset?.contentHash !== expect.assetHash) return { ok: false, reason: '资产内容哈希不匹配' };
	if (!r.status) return { ok: false, reason: '回执缺 status' };
	if (r.status === 'error') return { ok: false, reason: r.error ?? '引擎报告错误' };
	return { ok: true, status: r.status };
}

export async function readReceipt(root: FileSystemDirectoryHandle): Promise<unknown | null> {
	try {
		const dir = await root.getDirectoryHandle('ImpostorStudioBridge');
		const file = await (await dir.getFileHandle('receipt.json')).getFile();
		return JSON.parse(await file.text());
	} catch {
		return null;
	}
}
