'use server'

import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { getChecklistMasterIds, getEffectiveChecklistId } from '@/utils/progress'

// === ACTIONS: HITUNG SKOR SAW ===
export async function calculateULOKSAW(ulokId: string, options?: { skipRevalidate?: boolean }) {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      throw new Error('Unauthorized: Silakan login kembali')
    }

    const [subRes, docRes] = await Promise.all([
      supabase
        .from('ulok_submissions')
        .select(`
          *,
          ulok_pemilik(*),
          ulok_sertifikat(*),
          ulok_legal(*),
          ulok_jaminan(*),
          metode_saw(*)
        `)
        .eq('id', ulokId)
        .single(),
      supabase
        .from('documents')
        .select('id, checklist_id, document_type, is_verified, is_latest')
        .eq('ulok_id', ulokId),
    ])

    if (subRes.error || !subRes.data) {
      throw new Error('Gagal mengambil data usulan lokasi: ' + (subRes.error?.message || 'Data tidak ditemukan'))
    }
    if (docRes.error) {
      throw new Error('Gagal mengambil dokumen pendukung: ' + docRes.error.message)
    }

    const rawSubmission: any = subRes.data
    const submission = {
      ...rawSubmission,
      ...(rawSubmission.ulok_pemilik || {}),
      ...(rawSubmission.ulok_sertifikat || {}),
      ...(rawSubmission.ulok_legal || {}),
      ...(rawSubmission.ulok_jaminan || {}),
      ...(rawSubmission.metode_saw || {}),
    }

    const latestDocs = (docRes.data || []).filter((d) => d.is_latest !== false)

    // === KRITERIA C1: KELENGKAPAN DOKUMEN (DEDUPLIKASI UNIK PER CHECKLIST_ID) ===
    const jbh = submission.jenis_badan_hukum
    const checklistMasterIds = getChecklistMasterIds(submission, latestDocs)
    const denominator = checklistMasterIds.length

    const verifiedUniqueIds = new Set<number>()
    for (const doc of latestDocs) {
      if (doc.is_verified !== true) continue
      const effectiveId = getEffectiveChecklistId(doc, jbh)
      if (effectiveId !== null && checklistMasterIds.includes(effectiveId)) {
        verifiedUniqueIds.add(effectiveId)
      }
    }

    const numerator = verifiedUniqueIds.size
    const pct = denominator > 0 ? Math.min(100, (numerator / denominator) * 100) : 0

    let c1_score = 1
    if (numerator === 0 || pct === 0) {
      c1_score = 1
    } else if (pct >= 80) {
      c1_score = 5
    } else if (pct >= 60) {
      c1_score = 4
    } else if (pct >= 40) {
      c1_score = 3
    } else if (pct >= 20) {
      c1_score = 2
    } else {
      c1_score = 1
    }

    // === KRITERIA C2: DURASI MOBILISASI ===
    let c2_score = 1
    let durasi = 0

    if (submission.status === 'Approved' && submission.first_in_review_at && submission.approved_at) {
      const tanggalAkhir = new Date(submission.approved_at)
      const diffTime = tanggalAkhir.getTime() - new Date(submission.first_in_review_at).getTime()
      durasi = Math.max(1, Math.floor(diffTime / (1000 * 60 * 60 * 24)))
    }

    if (durasi > 0 && submission.status === 'Approved') {
      if (durasi < 5) {
        c2_score = 5
      } else if (durasi <= 12) {
        c2_score = 4
      } else if (durasi <= 20) {
        c2_score = 3
      } else if (durasi <= 30) {
        c2_score = 2
      } else {
        c2_score = 1
      }
    }

    // === KRITERIA C3: HARGA SEWA ===
    const harga = submission.harga_sewa
    let c3_score = 1

    if (harga !== null && harga !== undefined && harga > 0) {
      if (harga < 250000000) {
        c3_score = 5
      } else if (harga <= 350000000) {
        c3_score = 4
      } else if (harga <= 450000000) {
        c3_score = 3
      } else if (harga <= 550000000) {
        c3_score = 2
      } else {
        c3_score = 1
      }
    }

    // === PERHITUNGAN SPK SAW ===
    const R_c1 = c1_score / 5
    const R_c2 = c2_score / 5
    const R_c3 = c3_score / 5

    // Bobot kriteria: C1=45%, C2=35%, C3=20%
    const final_score = 0.45 * R_c1 + 0.35 * R_c2 + 0.2 * R_c3

    // === ANALISIS OTOMATIS ===
    let base_notes = ''
    if (submission.status === 'Draft') {
      base_notes = '⚠️ Berkas belum diajukan oleh Cabang.'
    } else if (submission.status === 'In Review' || submission.status === 'Revisi') {
      base_notes =
        submission.status === 'Revisi'
          ? '⚠️ **Menunggu Perbaikan Revisi.** Skor masih bersifat berjalan hingga dokumen perbaikan diverifikasi kembali oleh Assessor.'
          : '⏳ **Menunggu Review.** Skor saat ini belum dapat ditentukan karena proses review legal masih berlangsung oleh Assessor.'
    } else if (final_score >= 0.75) {
      const maxScore = Math.max(c1_score, c2_score, c3_score)
      if (c1_score === maxScore) {
        base_notes =
          '🔥 **Rekomendasi Utama!** Nilai kelayakan tinggi didominasi oleh aspek kelengkapan dokumen berdasarkan checklist assessor yang aman dan bersih. Lokasi ini sangat minim risiko hukum di masa depan.'
      } else if (c2_score === maxScore) {
        base_notes =
          '🔥 **Sangat Layak Eksekusi!** Lokasi ini unggul karena durasi review legal yang sangat cepat dan efisien, menunjukkan kesiapan proses administrasi yang optimal.'
      } else {
        base_notes =
          '🔥 **Peluang Investasi Tinggi!** Keunggulan utama lokasi ini ada pada efisiensi biaya. Total biaya sewa masa 5 tahun berada jauh di bawah rata-rata pasar, menjamin Payback Period yang lebih cepat.'
      }
    } else {
      const minScore = Math.min(c1_score, c2_score, c3_score)
      if (c1_score === minScore) {
        base_notes =
          '⚠️ **Penundaan Direkomendasikan.** Skor akhir rendah akibat kelengkapan dokumen wajib berdasarkan verifikasi checklist assessor masih minim. Segera lengkapi berkas.'
      } else if (c2_score === minScore) {
        base_notes =
          '⚠️ **Evaluasi Operasional.** Durasi review legal yang lambat menunjukkan hambatan administrasi. Risiko momentum pembukaan gerai terlewat.'
      } else {
        base_notes =
          '⚠️ **Risiko Finansial Tinggi!** Total biaya sewa masa 5 tahun tergolong sangat mahal. Beban pengeluaran finansial berisiko menekan profitabilitas gerai.'
      }
    }

    let saw_analysis_notes = base_notes

    const isC1Default = numerator === 0 || pct === 0
    const isC2Default = !submission.first_in_review_at
    const isC3Default = harga === null || harga === undefined || harga === 0

    if (isC1Default || isC2Default || isC3Default) {
      saw_analysis_notes +=
        '\n\n*Catatan: Skor saat ini masih bersifat sementara (berjalan) karena pengisian data finansial atau review dokumen belum sepenuhnya rampung.*'
    }

    // === UPDATE DATABASE ===
    const { error: updateError } = await supabase.from('metode_saw').upsert({
      ulok_id: ulokId,
      c1_score,
      c2_score,
      c3_score,
      final_score,
      saw_analysis_notes,
    })

    if (updateError) {
      throw new Error('Gagal memperbarui nilai analisis SAW di database: ' + updateError.message)
    }

    if (!options?.skipRevalidate) {
      revalidatePath('/admin/assessor/pengelompokan')
      revalidatePath('/admin/assessor/peringkat')
      revalidatePath('/admin/cabang/peringkat')
    }

    return {
      success: true,
      data: {
        c1_score,
        c2_score,
        c3_score,
        final_score,
        saw_analysis_notes,
      },
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
    }
  }
}

// === ACTIONS: AMBIL LEADERBOARD SAW ===
export async function getSAWLeaderboard() {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      throw new Error('Unauthorized: Silakan login kembali')
    }

    const { data: rawData, error } = await supabase
      .from('ulok_submissions')
      .select(`
        *,
        profiles:admin_id (
          id,
          full_name,
          branch_id,
          branches:branch_id (
            id,
            nama_cabang
          )
        ),
        metode_saw(*)
      `)

    if (error) {
      throw new Error('Gagal mengambil leaderboard: ' + error.message)
    }

    if (rawData) {
      const missingItems = rawData.filter((item) => !item.metode_saw && item.status !== 'Draft')
      if (missingItems.length > 0) {
        await Promise.all(
          missingItems.map(async (item) => {
            try {
              const calcRes = await calculateULOKSAW(item.id, { skipRevalidate: true })
              if (calcRes.success && calcRes.data) {
                item.metode_saw = calcRes.data
              }
            } catch (sawErr) {
              console.error(`Gagal menghitung SAW on-demand untuk ${item.id}:`, sawErr)
            }
          })
        )
      }
    }

    const data = (rawData || [])
      .map((item: any) => ({
        ...item,
        ...(item.metode_saw || {}),
      }))
      .sort((a, b) => (b.final_score || 0) - (a.final_score || 0))

    return {
      success: true,
      data: data || [],
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
    }
  }
}

// === ACTIONS: LOADER PERINGKAT CABANG DALAM 1 REQUEST (PARALEL) ===
export async function getCabangLeaderboardData() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      throw new Error('Unauthorized: Silakan login kembali')
    }

    const [profileRes, leaderboardRes] = await Promise.all([
      supabase.from('profiles').select('branch_id').eq('id', user.id).single(),
      supabase.from('ulok_submissions').select(`
        *,
        profiles:admin_id (
          id,
          full_name,
          branch_id,
          branches:branch_id (
            id,
            nama_cabang
          )
        ),
        metode_saw(*)
      `),
    ])

    if (leaderboardRes.error) {
      throw new Error('Gagal mengambil leaderboard: ' + leaderboardRes.error.message)
    }

    const branchId = profileRes.data?.branch_id ?? null
    const rawData = leaderboardRes.data || []

    const missingItems = rawData.filter(
      (item: any) => item.profiles?.branch_id === branchId && !item.metode_saw && item.status !== 'Draft'
    )
    if (missingItems.length > 0) {
      await Promise.all(
        missingItems.map(async (item: any) => {
          const calcRes = await calculateULOKSAW(item.id, { skipRevalidate: true })
          if (calcRes.success && calcRes.data) {
            item.metode_saw = calcRes.data
          }
        })
      )
    }

    const data = rawData
      .map((item: any) => ({
        ...item,
        ...(item.metode_saw || {}),
      }))
      .sort((a, b) => (b.final_score || 0) - (a.final_score || 0))

    return {
      success: true,
      data,
      userBranchId: branchId,
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
      data: [],
      userBranchId: null,
    }
  }
}

// === ACTIONS: AMBIL USER BRANCH ID ===
export async function getCurrentUserBranchId() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return null

    const { data: profile } = await supabase
      .from('profiles')
      .select('branch_id')
      .eq('id', user.id)
      .single()

    return profile?.branch_id || null
  } catch {
    return null
  }
}
