/* pdf.spec.js — PDF laporan inspeksi selesai. Persetujuan baru TIDAK bertanda
 * tangan (K-33); persetujuan LAMA yang bertanda tangan tetap dicetak dengan
 * gambarnya, dengan watermark di posisi TERSIMPAN (bukan posisi baru) — data
 * lama itu ditempelkan lewat support/db.js attachLegacySignature().
 *
 * Isi PDF sendiri berupa satu gambar per halaman (html2pdf/html2canvas), jadi
 * bukti rendering diambil dari #pdfContent yang dipotret html2pdf: piksel
 * merah watermark diukur dan dibandingkan dengan posisi tersimpan di API.
 * Berkas tanda tangan tersimpan dibuktikan tidak berubah (byte identik).
 */

import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect } from './support/test.js';
import { loginViaUi, allInspeksiRow } from './support/ui.js';
import { apiLogin, approveViaApi, createInspectionFixture } from './support/api.js';
import { attachLegacySignature } from './support/db.js';

/**
 * PDF yang benar-benar berisi halaman: html2pdf menanam setiap halaman sebagai
 * gambar JPEG. Sebelum rilis ini PDF selalu kosong (~3 KB, tanpa gambar) —
 * header %PDF saja tidak cukup sebagai bukti.
 */
function expectRenderedPdf(bytes) {
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.includes(Buffer.from('/Subtype /Image')), 'PDF memuat gambar halaman').toBe(true);
    expect(bytes.length, 'PDF tidak kosong').toBeGreaterThan(50_000);
}

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const PNG_BYTES = readFileSync(path.join(FIXTURES, 'signature.png'));
const JPEG_BYTES = readFileSync(path.join(FIXTURES, 'signature.jpg'));
// Rasio aspek SESUNGGUHNYA dari aset logo watermark (header PNG), bukan asumsi.
const LOGO_BYTES = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'asset', 'company_logo.png'));
const LOGO_ASPECT = LOGO_BYTES.readUInt32BE(16) / LOGO_BYTES.readUInt32BE(20);

async function fetchJson(session, url) {
    const res = await session.context.get(url);
    expect(res.status()).toBe(200);
    return res.json();
}

/** Piksel merah (watermark) per gambar tanda tangan di #pdfContent, per tahap. */
async function measureSignatures(page) {
    return page.evaluate(async () => {
        const out = {};
        for (const item of document.querySelectorAll('#pdfContent .sign-item[data-stage]')) {
            const img = item.querySelector('img.pdf-signature');
            if (!img) { out[item.dataset.stage] = null; continue; }
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const context = canvas.getContext('2d');
            context.drawImage(img, 0, 0);
            const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
            let count = 0; let minX = Infinity; let maxX = -1; let minY = Infinity; let maxY = -1;
            for (let i = 0; i < data.length; i += 4) {
                const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
                if (a > 0 && r > 150 && r - g > 40 && r - b > 40) {
                    const p = i / 4; const x = p % canvas.width; const y = Math.floor(p / canvas.width);
                    count++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
                }
            }
            out[item.dataset.stage] = {
                src: img.getAttribute('src'), width: canvas.width, height: canvas.height, red: count,
                centerX: (minX + maxX) / 2 / canvas.width, centerY: (minY + maxY) / 2 / canvas.height,
                widthRatio: (maxX - minX + 1) / canvas.width,
                heightRatio: (maxY - minY + 1) / canvas.height,
            };
        }
        return out;
    });
}

test('PDF inspeksi dengan tanda tangan LAMA: keempat tahap tertanam (termasuk Manajer SHE); watermark di posisi tersimpan persis; tanpa watermark bersih; berkas tanda tangan tidak berubah', async ({ page }) => {
    const arif = await apiLogin('arif');
    const inspection = await createInspectionFixture(arif);
    for (const [username, stage] of [['dewi', 'koordinator_k3l'], ['andi', 'manajer'], ['sari', 'manajer_she'], ['hadi', 'ketua_p2k3']]) {
        await approveViaApi(await apiLogin(username), inspection.id, stage);
    }
    const approved = await fetchJson(arif, `/api/inspections/${inspection.id}`);
    expect(approved.status).toBe('completed');
    const ids = Object.fromEntries(approved.approvalHistory.map((entry) => [entry.stage, entry.id]));
    // Data lama: tanda tangan (PNG/JPEG, upload/canvas) + watermark pada dua tahap.
    await attachLegacySignature(ids.koordinator_k3l, { bytes: PNG_BYTES, watermark: { x: 0.3, y: 0.62 } });
    await attachLegacySignature(ids.manajer, { bytes: PNG_BYTES, method: 'canvas' });
    await attachLegacySignature(ids.manajer_she, { bytes: PNG_BYTES });
    await attachLegacySignature(ids.ketua_p2k3, { bytes: JPEG_BYTES, mime: 'image/jpeg', watermark: { x: 0.7, y: 0.35 } });
    const saved = await fetchJson(arif, `/api/inspections/${inspection.id}`);
    const byStage = Object.fromEntries(saved.approvalHistory.map((entry) => [entry.stage, entry]));

    const logoFailures = [];
    page.on('requestfailed', (req) => { if (req.url().includes('company_logo.png')) logoFailures.push(req.url()); });
    page.on('response', (res) => { if (res.url().includes('company_logo.png') && res.status() >= 400) logoFailures.push(`${res.status()} ${res.url()}`); });
    await loginViaUi(page, 'arif');
    const row = await allInspeksiRow(page, inspection.id);
    const signatureRequests = [];
    page.on('request', (req) => { if (/\/approvals\/\d+\/signature$/.test(req.url())) signatureRequests.push(req.url()); });
    const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 30_000 }),
        row.locator('[data-action="cetakPDF"]').click(),
    ]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^Laporan_Inspeksi_${inspection.id}_.*\\.pdf$`));
    expectRenderedPdf(readFileSync(await download.path()));
    await expect(page.locator('#toastMessage')).toContainText('berhasil dicetak');

    // Diambil lewat endpoint terotorisasi (satu per tahap), dirender sebagai blob: (bukan URL API, bukan base64).
    expect(signatureRequests).toHaveLength(4);
    const measured = await measureSignatures(page);
    for (const stage of ['koordinator_k3l', 'manajer', 'manajer_she', 'ketua_p2k3']) {
        expect(measured[stage], stage).not.toBeNull();
        expect(measured[stage].src).toMatch(/^blob:/);
    }
    for (const stage of ['koordinator_k3l', 'ketua_p2k3']) {
        const { x, y } = byStage[stage].watermark;
        const m = measured[stage];
        expect(m.red, `${stage}: watermark tergambar`).toBeGreaterThan(50);
        expect(Math.abs(m.centerX - x), `${stage}: tengah X = ${x}`).toBeLessThan(0.03);
        expect(Math.abs(m.centerY - y), `${stage}: tengah Y = ${y}`).toBeLessThan(0.06);
        // Ukuran = logo (aturan "contain" 35% lebar / 65% tinggi, rasio aspek aset asli) —
        // bukan teks lama yang jauh lebih pipih; juga utuh di dalam gambar tanda tangan.
        const expectedWidth = Math.min(0.35 * m.width, 0.65 * m.height * LOGO_ASPECT);
        expect(Math.abs(m.widthRatio - expectedWidth / m.width), `${stage}: lebar logo`).toBeLessThan(0.03);
        expect(Math.abs(m.heightRatio - expectedWidth / LOGO_ASPECT / m.height), `${stage}: tinggi logo`).toBeLessThan(0.04);
    }
    expect(logoFailures, 'aset logo termuat tanpa galat').toEqual([]);
    expect(byStage.manajer.watermark).toBeNull();
    expect(measured.manajer.red, 'tanpa watermark: tidak ada piksel watermark').toBe(0);

    // Berkas tanda tangan tersimpan tidak disentuh rendering PDF.
    for (const [stage, bytes] of [['koordinator_k3l', PNG_BYTES], ['manajer', PNG_BYTES], ['manajer_she', PNG_BYTES], ['ketua_p2k3', JPEG_BYTES]]) {
        const res = await arif.context.get(`/api/inspections/${inspection.id}/approvals/${byStage[stage].id}/signature`);
        expect(Buffer.compare(await res.body(), bytes), stage).toBe(0);
    }
});

test('PDF: persetujuan tanpa tanda tangan (semua yang baru) -> blok pengesahan berisi nama & tanggal, tanpa gambar/keterangan; inspeksi yang belum selesai tidak bisa dicetak', async ({ page }) => {
    const arif = await apiLogin('arif');
    const inReview = await createInspectionFixture(arif);
    const completed = await createInspectionFixture(arif);
    for (const [username, stage] of [['dewi', 'koordinator_k3l'], ['andi', 'manajer'], ['sari', 'manajer_she'], ['hadi', 'ketua_p2k3']]) {
        await approveViaApi(await apiLogin(username), completed.id, stage);
    }

    await loginViaUi(page, 'arif');
    // Belum selesai: tombol PDF tidak dirender sama sekali (bukan tombol nonaktif).
    await expect((await allInspeksiRow(page, inReview.id)).locator('.btn-pdf, [data-action="cetakPDF"]')).toHaveCount(0);

    const signatureRequests = [];
    page.on('request', (req) => { if (/\/approvals\/\d+\/signature$/.test(req.url())) signatureRequests.push(req.url()); });
    const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 30_000 }),
        (await allInspeksiRow(page, completed.id)).locator('[data-action="cetakPDF"]').click(),
    ]);
    expectRenderedPdf(readFileSync(await download.path()));
    expect(signatureRequests, 'tidak ada tanda tangan untuk diambil').toHaveLength(0);
    await expect(page.locator('#pdfContent img.pdf-signature')).toHaveCount(0);
    await expect(page.locator('#pdfContent .pdf-signature-note')).toHaveCount(0);
    await expect(page.locator('#pdfContent .sign-item[data-stage] .sign-name')).toHaveText(['Dewi', 'Andi', 'Sari', 'Hadi']);
    await expect(page.locator('#pdfContent')).not.toContainText('Tanpa tanda tangan');
    await expect(page.locator('#pdfContent')).not.toContainText('tanda tangan elektronik');
});
