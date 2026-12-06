/* signature-storage.js — berkas tanda tangan persetujuan LAMA.
 *
 * Sejak K-33 (docs/DECISIONS.md) persetujuan baru tidak bertanda tangan, jadi
 * tidak ada lagi penerimaan/penulisan berkas. Yang tersisa hanya yang
 * dibutuhkan untuk tanda tangan yang SUDAH tersimpan: pola path yang sah dan
 * penghapusan berkas saat inspeksinya dihapus Admin.
 *
 * Lokasi: uploads/signatures/<uuid>.<png|jpg>. Folder ini tidak disajikan
 * statis oleh Express; karena vhost Laragon menjadikan folder proyek
 * DocumentRoot Apache, folder ini juga diberi .htaccess "Require all denied"
 * (dibuat otomatis saat server mulai). Satu-satunya jalan membaca berkasnya:
 * GET /api/inspections/:id/approvals/:approvalId/signature (butuh sesi +
 * visibilitas inspeksi).
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { UPLOAD_DIR } from './upload.js';

export const SIGNATURE_DIR = path.join(UPLOAD_DIR, 'signatures');

mkdirSync(SIGNATURE_DIR, { recursive: true });
const HTACCESS = path.join(SIGNATURE_DIR, '.htaccess');
if (!existsSync(HTACCESS)) writeFileSync(HTACCESS, 'Require all denied\n');

/** Path tersimpan yang sah: persis "signatures/<uuid>.png|jpg" — tidak ada bentuk lain yang pernah dibaca/dihapus. */
const STORED_PATH = /^signatures\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg)$/;

export function isStoredSignaturePath(storedPath) {
    return typeof storedPath === 'string' && STORED_PATH.test(storedPath);
}

/** Menghapus SATU berkas tanda tangan lama. Best-effort; path di luar pola tidak pernah disentuh. */
export async function removeSignatureFile(storedPath) {
    if (!isStoredSignaturePath(storedPath)) return;
    await unlink(path.join(UPLOAD_DIR, storedPath)).catch(() => {});
}
