/* approval.spec.js — Phase 14.1-G: APPROVAL #9-12, diperbarui Phase 17.2
 * (tiga tahap berkode string, riwayat append-only, alasan penolakan wajib,
 * wewenang lewat domain/inspection-policy.js).
 *
 * Setiap test membuat inspeksi fixture-nya SENDIRI lewat API (support/api.js)
 * — tidak ada test yang bergantung pada inspeksi buatan test lain. Fixture
 * dibuat di plant 1, plant yang ditugaskan ke koordinator seed "dewi".
 */

import { API } from './support/env.js';
import { test, expect } from './support/test.js';
import { loginViaUi, allInspeksiRow } from './support/ui.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiLogin, approveViaApi, createInspectionFixture } from './support/api.js';
import { attachLegacySignature } from './support/db.js';

const SIGNATURE_PNG = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'signature.png'));


/** Tombol Pengesahan (stempel) di tab Inspeksi — hanya ada untuk peninjau yang berwenang atas tahap berjalan. */
async function openApprovalModalFor(page, inspectionId) {
    const row = await allInspeksiRow(page, inspectionId);
    await row.getByTestId('row-approve-btn').click();
    await expect(page.locator('#approvalModal')).toHaveClass(/show/);
}

/**
 * Pengguna yang bukan peninjau tahap berjalan tidak mendapat tombol Pengesahan
 * (tidak lagi modal "Status Persetujuan" untuk semua); status & riwayatnya
 * dibaca di Detail ("Lihat"), yang hanya-baca untuk siapa pun.
 */
async function openReadOnlyStatusFor(page, inspectionId) {
    const row = await allInspeksiRow(page, inspectionId);
    await expect(row.getByTestId('row-approve-btn')).toHaveCount(0);
    await row.getByTestId('row-detail-btn').click();
    await expect(page.locator('#detailModal')).toHaveClass(/show/);
    return page.locator('#detailContent');
}

/**
 * Membaca inspeksi lewat API dengan sesi `requestContext` (page.request milik
 * pengguna UI, atau context apiLogin()). Sejak Phase 17.3A server hanya
 * menyajikan inspeksi yang boleh dilihat sesi itu — penolak tidak melihat
 * inspeksi yang sedang direvisi, jadi hasil keputusan umumnya dibaca sebagai
 * pemiliknya (Safety Officer pembuat).
 */
async function fetchInspection(requestContext, inspectionId) {
    const res = await requestContext.get(`${API}/inspections/${inspectionId}`);
    expect(res.status(), 'inspeksi harus terlihat oleh sesi pembacanya').toBe(200);
    return res.json();
}

// K-33: "cukup setujui" — tanpa tanda tangan. "Setujui" meminta konfirmasi
// (dialog browser) lalu langsung mengirim { stageId } sebagai JSON; tidak ada
// modal tanda tangan lagi.
test('koordinator K3L plant yang bersangkutan: Setujui -> konfirmasi -> persetujuan terkirim tanpa tanda tangan, tahap maju ke Manajer', async ({ page }) => {
    const arif = await apiLogin('arif');
    const inspection = await createInspectionFixture(arif);

    await loginViaUi(page, 'dewi');
    await openApprovalModalFor(page, inspection.id);
    await expect(page.locator('#signatureModal')).toHaveCount(0);

    // Batal di dialog konfirmasi: tidak ada permintaan, tidak ada perubahan.
    let approveRequests = 0;
    page.on('request', (req) => { if (req.url().endsWith(`/inspections/${inspection.id}/approve`)) approveRequests += 1; });
    const approveButton = page.locator('#approvalContent').getByRole('button', { name: /Setujui/ });
    const [cancelDialog] = await Promise.all([page.waitForEvent('dialog'), approveButton.click()]);
    expect(cancelDialog.type()).toBe('confirm');
    expect(cancelDialog.message()).toContain(inspection.id);
    await cancelDialog.dismiss();
    await expect(page.locator('#approvalModal')).toHaveClass(/show/);
    expect(approveRequests).toBe(0);
    expect((await fetchInspection(arif.context, inspection.id)).approvalHistory).toHaveLength(0);

    // Konfirmasi: tepat satu permintaan JSON hanya berisi stageId.
    const requestSent = page.waitForRequest((req) => req.url().endsWith(`/inspections/${inspection.id}/approve`));
    const [acceptDialog] = await Promise.all([page.waitForEvent('dialog'), approveButton.click()]);
    await acceptDialog.accept();
    const request = await requestSent;
    expect(request.postDataJSON()).toEqual({ stageId: 'koordinator_k3l' });
    await expect(page.locator('#toastMessage')).toContainText('telah menyetujui inspeksi');
    await expect(page.locator('#approvalModal')).not.toHaveClass(/show/);

    const body = await fetchInspection(arif.context, inspection.id);
    expect(body.status).toBe('in_review');
    expect(body.currentApprovalStage).toBe('manajer');
    expect(body.approvalHistory).toHaveLength(1);
    expect(body.approvalHistory[0]).toMatchObject({
        stage: 'koordinator_k3l', attempt: 1, decision: 'approved', reviewerName: 'Dewi', signatureMethod: null, hasSignature: false,
    });
});

test('koordinator K3L bisa menolak dengan alasan — inspeksi perlu revisi, tahap tetap di Koordinator', async ({ page }) => {
    const arif = await apiLogin('arif');
    const inspection = await createInspectionFixture(arif);

    await loginViaUi(page, 'dewi');
    await openApprovalModalFor(page, inspection.id);

    // Phase 17.3B: alasan wajib diisi lewat modal penolakan (menggantikan prompt()).
    await page.locator('#approvalContent').getByRole('button', { name: /Tolak/ }).click();
    const rejectModal = page.locator('#rejectModal');
    await expect(rejectModal).toHaveClass(/show/);

    // Alasan kosong ditolak di form, tanpa mengirim apa pun.
    await rejectModal.getByRole('button', { name: 'Tolak Inspeksi' }).click();
    await expect(page.locator('#toastMessage')).toContainText('Alasan penolakan wajib diisi');
    await expect(rejectModal).toHaveClass(/show/);

    await rejectModal.getByLabel(/Alasan penolakan/).fill('Foto area kurang jelas');
    const [rejectRequest] = await Promise.all([
        page.waitForRequest((req) => req.url().endsWith(`/inspections/${inspection.id}/reject`)),
        rejectModal.getByRole('button', { name: 'Tolak Inspeksi' }).click(),
    ]);
    expect(rejectRequest.postDataJSON()).toEqual({ stageId: 'koordinator_k3l', reason: 'Foto area kurang jelas' });
    await expect(page.locator('#toastMessage')).toContainText('menolak inspeksi');
    await expect(rejectModal).not.toHaveClass(/show/);

    const body = await fetchInspection(arif.context, inspection.id);
    expect(body.status).toBe('revision_required');
    expect(body.currentApprovalStage).toBe('koordinator_k3l');
    expect(body.approvalHistory[0]).toMatchObject({ stage: 'koordinator_k3l', decision: 'rejected', rejectionReason: 'Foto area kurang jelas' });
});

test('Safety Officer: tanpa tombol Pengesahan; status & riwayat hanya-baca di Detail (tanpa Setujui/Tolak); persetujuan/penolakan langsung tetap ditolak server', async ({ page }) => {
    const arif = await apiLogin('arif');
    const dewi = await apiLogin('dewi');
    const inspection = await createInspectionFixture(arif);
    // Riwayat: Koordinator menolak, pemilik mengajukan ulang -> kembali menunggu Koordinator.
    const reject = await dewi.context.post(`/api/inspections/${inspection.id}/reject`, {
        headers: { 'X-CSRF-Token': dewi.csrfToken }, data: { stageId: 'koordinator_k3l', reason: 'Lengkapi foto area' },
    });
    expect(reject.status()).toBe(200);
    const resubmit = await arif.context.post(`/api/inspections/${inspection.id}/submit`, { headers: { 'X-CSRF-Token': arif.csrfToken } });
    expect(resubmit.status()).toBe(200);

    // arif (safety_officer) — pembuat inspeksi, BUKAN tahap pengesahan.
    await loginViaUi(page, 'arif');
    const content = await openReadOnlyStatusFor(page, inspection.id);
    await expect(content.getByRole('button', { name: /Setujui|Tolak/ })).toHaveCount(0);
    await expect(content.locator('[data-action="approveStage"], [data-action="rejectStage"]')).toHaveCount(0);
    await expect(content).toContainText('Menunggu persetujuan Koordinator K3L Bagian');
    await expect(content.getByTestId('stage-attempt')).toHaveCount(1);
    await expect(content.getByTestId('stage-attempt')).toContainText('Alasan: Lengkapi foto area');
    await page.keyboard.press('Escape');

    // Pemeriksaan di browser bukan otorisasi: kirim langsung ke server dengan
    // sesi arif sendiri — server yang harus menolak, tanpa perubahan apa pun.
    const { csrfToken } = await (await page.request.get(`${API}/auth/me`)).json();
    const directApprove = await page.request.post(`${API}/inspections/${inspection.id}/approve`, {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { stageId: 'koordinator_k3l' },
    });
    expect(directApprove.status()).toBe(403);
    const directReject = await page.request.post(`${API}/inspections/${inspection.id}/reject`, {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { stageId: 'koordinator_k3l', reason: 'Menolak inspeksi sendiri' },
    });
    expect(directReject.status()).toBe(403);

    const body = await fetchInspection(page.request, inspection.id);
    expect(body.approvalHistory, 'hanya penolakan Koordinator — permintaan pemilik ditolak server').toHaveLength(1);
    expect([body.status, body.currentApprovalStage]).toEqual(['in_review', 'koordinator_k3l']);
    await arif.context.dispose();
    await dewi.context.dispose();
});

test('peninjau berwenang: Koordinator plant-nya melihat "Pengesahan Inspeksi" dengan Setujui DAN Tolak di tahapnya saja; Admin tanpa tombol Pengesahan, Detail hanya-baca', async ({ page }) => {
    const arif = await apiLogin('arif');
    const inspection = await createInspectionFixture(arif);

    await loginViaUi(page, 'dewi');
    await openApprovalModalFor(page, inspection.id);
    const content = page.locator('#approvalContent');
    await expect(page.locator('#approvalModalTitle')).toHaveText(/Pengesahan Inspeksi/);
    await expect(page.locator('#approvalModalTitle')).not.toHaveText(/Status Persetujuan/);
    await expect(content.locator('[data-action="approveStage"]')).toHaveCount(1);
    await expect(content.locator('[data-action="rejectStage"]')).toHaveCount(1);
    await expect(content.locator('[data-action="approveStage"]')).toHaveAttribute('data-stage', 'koordinator_k3l');
    await expect(content.locator('[data-action="rejectStage"]')).toHaveAttribute('data-stage', 'koordinator_k3l');
    await expect(content.getByTestId('stage-readonly')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Admin melihat inspeksi yang sedang direview, tapi bukan tahap pengesahan.
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page.getByTestId('user-name')).not.toBeVisible();
    await loginViaUi(page, 'admin');
    const detail = await openReadOnlyStatusFor(page, inspection.id);
    await expect(detail.locator('[data-action="approveStage"], [data-action="rejectStage"]')).toHaveCount(0);
    await expect(detail).toContainText('Menunggu persetujuan Koordinator K3L Bagian');
    await arif.context.dispose();
});

test('Koordinator yang sudah menyetujui tetap melihat inspeksinya di tahap Manajer — hanya-baca, tanpa Setujui/Tolak; server tetap menolak keputusan', async ({ page }) => {
    const arif = await apiLogin('arif');
    const dewi = await apiLogin('dewi');
    const inspection = await createInspectionFixture(arif);
    await approveViaApi(dewi, inspection.id, 'koordinator_k3l');

    await loginViaUi(page, 'dewi');
    // Baris masih ada di daftar dewi (riwayat persetujuannya), tanpa tombol Pengesahan.
    const content = await openReadOnlyStatusFor(page, inspection.id);
    await expect(content.locator('[data-action="approveStage"], [data-action="rejectStage"]')).toHaveCount(0);
    await expect(content).toContainText('Menunggu persetujuan Manajer Bagian');

    // Tahap miliknya tampil sebagai keputusan yang sudah diambil — tanpa gambar tanda tangan (K-33).
    const koordinator = content.locator('.approval-stage', { has: page.locator('.stage-title', { hasText: 'Koordinator K3L Bagian' }) });
    await expect(koordinator.locator('.stage-status')).toContainText('Disetujui');
    await expect(koordinator.locator('.stage-detail')).toContainText('Dewi');
    await expect(koordinator.getByTestId('stage-signature')).toHaveCount(0);
    await expect(koordinator).not.toContainText('Tanpa tanda tangan');
    await page.keyboard.press('Escape');

    const { csrfToken } = await (await page.request.get(`${API}/auth/me`)).json();
    const rejectOwnStage = await page.request.post(`${API}/inspections/${inspection.id}/reject`, {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { stageId: 'koordinator_k3l', reason: 'Menolak setelah menyetujui' },
    });
    expect([rejectOwnStage.status(), (await rejectOwnStage.json()).error]).toEqual([400, 'STAGE_NOT_CURRENT']);
    const managerStage = await page.request.post(`${API}/inspections/${inspection.id}/reject`, {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { stageId: 'manajer', reason: 'Bukan tahap saya' },
    });
    expect(managerStage.status()).toBe(403);

    const body = await fetchInspection(page.request, inspection.id);
    expect(body.approvalHistory, 'hanya persetujuan dewi').toHaveLength(1);
    expect([body.status, body.currentApprovalStage]).toEqual(['in_review', 'manajer']);
    await arif.context.dispose();
    await dewi.context.dispose();
});

test('alur pengesahan tidak bisa dilompati lewat UI — hanya tahap yang sedang berjalan yang punya tombol aksi', async ({ page }) => {
    const arif = await apiLogin('arif');
    const inspection = await createInspectionFixture(arif);

    await loginViaUi(page, 'dewi');
    await openApprovalModalFor(page, inspection.id);

    const approveButtons = page.locator('#approvalContent').getByRole('button', { name: /Setujui/ });
    await expect(approveButtons, 'hanya SATU tombol setujui — tahap Manajer dan Ketua belum menawarkan aksi apa pun').toHaveCount(1);
    await expect(approveButtons.first()).toHaveAttribute('data-stage', 'koordinator_k3l');
});

// Persetujuan LAMA (sebelum K-33) menyimpan tanda tangan — tetap tampil di riwayat lewat API terotorisasi.
test('persetujuan lama bertanda tangan tetap tampil (gambar + watermark) di riwayat; persetujuan baru di inspeksi yang sama tanpa gambar', async ({ page }) => {
    const arif = await apiLogin('arif');
    const dewi = await apiLogin('dewi');
    const inspection = await createInspectionFixture(arif);
    await approveViaApi(dewi, inspection.id, 'koordinator_k3l');
    await approveViaApi(await apiLogin('andi'), inspection.id, 'manajer');
    const [koordinatorApproval] = (await fetchInspection(arif.context, inspection.id)).approvalHistory;
    await attachLegacySignature(koordinatorApproval.id, { bytes: SIGNATURE_PNG, watermark: { x: 0.25, y: 0.75 } });

    await loginViaUi(page, 'arif');
    const content = await openReadOnlyStatusFor(page, inspection.id);
    const koordinator = content.locator('.approval-stage', { has: page.locator('.stage-title', { hasText: 'Koordinator K3L Bagian' }) });
    const manajer = content.locator('.approval-stage', { has: page.locator('.stage-title', { hasText: 'Manajer Bagian' }) });
    await expect(koordinator.getByTestId('stage-signature')).toHaveCount(1);
    await expect(koordinator.getByTestId('stage-watermark')).toHaveCount(1);
    const image = koordinator.getByTestId('stage-signature').locator('img:not(.signature-watermark)');
    await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    await expect(manajer.locator('.stage-status')).toContainText('Disetujui');
    await expect(manajer.getByTestId('stage-signature')).toHaveCount(0);
    await arif.context.dispose();
    await dewi.context.dispose();
});
