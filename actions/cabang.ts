'use server'

import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { createNotification, createNotificationsBulk } from '@/actions/superadmin'
import { calculateULOKSAW } from '@/actions/saw'
import { updateUlokProgressAndTimestamp } from './pengelompokan'
import {
  getEffectiveChecklistId,
  getChecklistMasterIds,
  getAllowedChecklistIdsForJbh,
  buildChecklistStatus,
} from '@/utils/progress'
import { getCachedChecklistMaster } from '@/utils/masterCache'

function formatBranchSubmissions(rawData: any[], checklistMaster: any[]) {
  return (rawData || []).map((item: any) => {
    const sawData = Array.isArray(item.metode_saw)
      ? item.metode_saw[0] || {}
      : item.metode_saw || {}

    const flattenedSubmission = {
      ...item,
      ...(item.ulok_pemilik || {}),
      ...(item.ulok_sertifikat || {}),
      ...(item.ulok_legal || {}),
      ...(item.ulok_jaminan || {}),
      ...sawData,
    }

    const docs = (item.documents || []).sort((a: any, b: any) => {
      if (a.is_latest !== b.is_latest) return a.is_latest ? -1 : 1
      return (
        (b.version || 1) - (a.version || 1) ||
        new Date(b.uploaded_at).getTime() - new Date(a.uploaded_at).getTime()
      )
    })

    const latestDocs = docs.filter((d: any) => d.is_latest !== false)
    const checklistMasterIds = getChecklistMasterIds(flattenedSubmission, latestDocs)
    const denominator = checklistMasterIds.length

    const uniqueUploadedIds = new Set<number>()
    for (const doc of latestDocs) {
      const effectiveId = getEffectiveChecklistId(doc, flattenedSubmission.jenis_badan_hukum)
      if (effectiveId !== null && checklistMasterIds.includes(effectiveId)) {
        uniqueUploadedIds.add(effectiveId)
      }
    }

    const numerator = uniqueUploadedIds.size
    const persentase =
      denominator > 0 ? parseFloat(((numerator / denominator) * 100).toFixed(2)) : 0

    const checklistStatus = buildChecklistStatus(
      checklistMaster,
      checklistMasterIds,
      latestDocs,
      flattenedSubmission.jenis_badan_hukum
    )

    return {
      ...item,
      ...sawData,
      numerator,
      denominator,
      persentase,
      checklistStatus,
    }
  })
}

// === ACTIONS: AMBIL DAFTAR USULAN LOKASI ===
export async function getUlokSubmissions() {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const [profileRes, checklistMaster] = await Promise.all([
      supabase.from('profiles').select('branch_id').eq('id', user.id).single(),
      getCachedChecklistMaster(),
    ])

    if (profileRes.error || !profileRes.data) {
      throw new Error('Profil pengguna atau data asal cabang tidak ditemukan')
    }

    if (!profileRes.data.branch_id) {
      return { success: true, data: [] }
    }

    const { data: siblingProfiles, error: siblingError } = await supabase
      .from('profiles')
      .select('id')
      .eq('branch_id', profileRes.data.branch_id)

    if (siblingError) throw siblingError

    const branchAdminIds = (siblingProfiles || []).map((profile) => profile.id)
    if (branchAdminIds.length === 0) {
      return { success: true, data: [] }
    }

    const { data: rawData, error } = await supabase
      .from('ulok_submissions')
      .select(`
        *,
        ulok_pemilik(*),
        ulok_sertifikat(*),
        ulok_legal(*),
        ulok_jaminan(*),
        documents (*),
        metode_saw(*)
      `)
      .in('admin_id', branchAdminIds)
      .order('created_at', { ascending: false })

    if (error) throw error

    const data = formatBranchSubmissions(rawData || [], checklistMaster)
    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: LOADER DASHBOARD ADMIN CABANG DALAM 1 REQUEST ===
export async function getCabangDashboardData() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const [profileRes, notifRes, checklistMaster] = await Promise.all([
      supabase.from('profiles').select('id, full_name, branch_id').eq('id', user.id).single(),
      supabase
        .from('notifications')
        .select('id, title, message, is_read, created_at, category, user_id')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(5),
      getCachedChecklistMaster(),
    ])

    if (profileRes.error || !profileRes.data) {
      throw new Error('Profil pengguna tidak ditemukan')
    }

    const currentProfile = profileRes.data
    let submissions: any[] = []

    if (currentProfile.branch_id) {
      const { data: siblingProfiles } = await supabase
        .from('profiles')
        .select('id')
        .eq('branch_id', currentProfile.branch_id)

      const branchAdminIds = (siblingProfiles || []).map((p) => p.id)
      if (branchAdminIds.length > 0) {
        const { data: rawData, error: subErr } = await supabase
          .from('ulok_submissions')
          .select(`
            *,
            ulok_pemilik(*),
            ulok_sertifikat(*),
            ulok_legal(*),
            ulok_jaminan(*),
            documents (*),
            metode_saw(*)
          `)
          .in('admin_id', branchAdminIds)
          .order('created_at', { ascending: false })

        if (subErr) throw subErr
        submissions = formatBranchSubmissions(rawData || [], checklistMaster)
      }
    }

    return {
      success: true,
      fullName: currentProfile.full_name || 'Pengguna',
      submissions,
      notifications: notifRes.data || [],
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
      fullName: 'Pengguna',
      submissions: [],
      notifications: [],
    }
  }
}

// === ACTIONS: AMBIL SUBMISSIONS FEEDBACK ===
export async function getFeedbackSubmissions() {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data: currentProfile, error: profileError } = await supabase
      .from('profiles')
      .select('branch_id')
      .eq('id', user.id)
      .single()

    if (profileError || !currentProfile) {
      throw new Error('Profil pengguna atau data asal cabang tidak ditemukan')
    }

    if (!currentProfile.branch_id) {
      return { success: true, data: [] }
    }

    const { data: siblingProfiles, error: siblingError } = await supabase
      .from('profiles')
      .select('id')
      .eq('branch_id', currentProfile.branch_id)

    if (siblingError) throw siblingError

    const branchAdminIds = (siblingProfiles || []).map((profile) => profile.id)
    if (branchAdminIds.length === 0) {
      return { success: true, data: [] }
    }

    const { data: rawData, error } = await supabase
      .from('ulok_submissions')
      .select(`
        *,
        comments (
          *,
          profiles:user_id (
            full_name,
            role
          )
        ),
        metode_saw(*)
      `)
      .in('admin_id', branchAdminIds)

    if (error) throw error

    const data = (rawData || []).map((item: any) => {
      const sawData = Array.isArray(item.metode_saw)
        ? item.metode_saw[0] || {}
        : item.metode_saw || {}
      return {
        ...item,
        ...sawData,
      }
    })

    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: HAPUS USULAN LOKASI ===
export async function deleteUlokSubmission(id: string) {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    // Bersihkan file fisik di Storage jika ada sebelum menghapus baris ULOK (child tables otomatis ON DELETE CASCADE)
    const { data: docs } = await supabase
      .from('documents')
      .select('file_url')
      .eq('ulok_id', id)

    const storagePaths = (docs || [])
      .map((d) => {
        const parts = (d.file_url || '').split('/dokumen-ulok/')
        return parts.length > 1 ? parts[1] : null
      })
      .filter(Boolean) as string[]

    if (storagePaths.length > 0) {
      await supabase.storage.from('dokumen-ulok').remove(storagePaths)
    }

    const { error } = await supabase.from('ulok_submissions').delete().eq('id', id)
    if (error) throw error

    revalidatePath('/admin/cabang/usulan-lokasi')
    revalidatePath('/admin/cabang')
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: BUAT USULAN LOKASI BARU ===
export async function createUlokSubmission(payload: {
  nama_lokasi: string
  jenis_badan_hukum: string
  nama_pemegang_hak: string
}) {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data: profileData } = await supabase
      .from('profiles')
      .select(`
        full_name,
        branch_id,
        branches (
          nama_cabang
        )
      `)
      .eq('id', user.id)
      .single()

    const { data, error } = await supabase
      .from('ulok_submissions')
      .insert([
        {
          admin_id: user.id,
          branch_id: profileData?.branch_id || null,
          nama_lokasi: payload.nama_lokasi,
          jenis_badan_hukum: payload.jenis_badan_hukum,
          nama_pemegang_hak: payload.nama_pemegang_hak,
          status: 'Draft',
        },
      ])
      .select()
      .single()

    if (error) throw error

    // Trigger trg_sync_submissions_to_child_tables otomatis membuat baris di 4 child tables;
    // kita cukup inisialisasi baris metode_saw.
    const newUlokId = data.id
    await supabase.from('metode_saw').upsert({ ulok_id: newUlokId })

    try {
      if (profileData) {
        const adminName = profileData.full_name
        const branchName = (profileData.branches as any)?.nama_cabang || 'Cabang Tidak Diketahui'

        const { data: staff } = await supabase
          .from('profiles')
          .select('id')
          .in('role', ['assessor', 'super_admin'])

        if (staff && staff.length > 0) {
          await createNotificationsBulk(
            'Usulan Lokasi (ULOK) Baru',
            `Admin ${adminName} dari ${branchName} telah menambahkan usulan lokasi baru: "${payload.nama_lokasi}" (Status: Draft).`,
            staff.map((s) => s.id),
            'submission'
          )
        }
      }
    } catch (notifErr) {
      console.error('Gagal memicu notifikasi ULOK baru:', notifErr)
    }

    revalidatePath('/admin/cabang/usulan-lokasi')
    revalidatePath('/admin/cabang')
    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

function flattenUlokRow(rawData: any) {
  if (!rawData) return null
  const sawData = Array.isArray(rawData.metode_saw)
    ? rawData.metode_saw[0] || {}
    : rawData.metode_saw || {}

  return {
    ...rawData,
    ...(rawData.ulok_pemilik || {}),
    ...(rawData.ulok_sertifikat || {}),
    ...(rawData.ulok_legal || {}),
    ...(rawData.ulok_jaminan || {}),
    ...sawData,
  }
}

// === ACTIONS: AMBIL DETAIL USULAN LOKASI ===
export async function getUlokDetail(id: string) {
  try {
    const supabase = await createClient()
    const { data: rawData, error } = await supabase
      .from('ulok_submissions')
      .select(`
        *,
        ulok_pemilik(*),
        ulok_sertifikat(*),
        ulok_legal(*),
        ulok_jaminan(*),
        metode_saw(*)
      `)
      .eq('id', id)
      .single()

    if (error) throw error

    return { success: true, data: flattenUlokRow(rawData) }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: LOADER FORM & DETAIL ULOK DALAM 1 REQUEST PARALEL ===
export async function getUlokFormPageData(
  ulokId: string,
  options?: { includeComments?: boolean; includeDocs?: boolean; includeProfile?: boolean }
) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const [detailRes, commentsRes, docsRes, profileRes] = await Promise.all([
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
      options?.includeComments
        ? supabase
            .from('comments')
            .select(`
              *,
              profiles:user_id (
                id,
                full_name,
                role
              )
            `)
            .eq('ulok_id', ulokId)
            .order('created_at', { ascending: true })
        : Promise.resolve({ data: null, error: null }),
      options?.includeDocs
        ? supabase
            .from('documents')
            .select('*')
            .eq('ulok_id', ulokId)
            .order('is_latest', { ascending: false })
            .order('version', { ascending: false })
            .order('uploaded_at', { ascending: false })
        : Promise.resolve({ data: null, error: null }),
      options?.includeProfile
        ? supabase
            .from('profiles')
            .select('id, full_name, role, branch_id')
            .eq('id', user.id)
            .single()
        : Promise.resolve({ data: null, error: null }),
    ])

    if (detailRes.error || !detailRes.data) {
      throw new Error(detailRes.error?.message || 'Data usulan lokasi tidak ditemukan')
    }

    return {
      success: true,
      userId: user.id,
      detail: flattenUlokRow(detailRes.data),
      comments: commentsRes.data || [],
      documents: docsRes.data || [],
      profile: profileRes.data || null,
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
      userId: null,
      detail: null,
      comments: [],
      documents: [],
      profile: null,
    }
  }
}

// === ACTIONS: AMBIL MASTER CHECKLIST ===
export async function getChecklistMaster(jenisBadanHukum: string) {
  try {
    const allMaster = await getCachedChecklistMaster()
    const data = allMaster.filter((cm) => cm.jenis_badan_hukum === jenisBadanHukum)
    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: AMBIL DOKUMEN YANG DIUPLOAD ===
export async function getUploadedDocuments(ulokId: string) {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('documents')
      .select('*')
      .eq('ulok_id', ulokId)
      .order('is_latest', { ascending: false })
      .order('version', { ascending: false })
      .order('uploaded_at', { ascending: false })

    if (error) throw error
    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: UPDATE DATA USULAN LOKASI ===
export async function updateUlokSubmission(id: string, payload: any) {
  try {
    const supabase = await createClient()

    const { data: currentUlok } = await supabase
      .from('ulok_submissions')
      .select('status, nama_lokasi, admin_id, first_in_review_at, jenis_badan_hukum')
      .eq('id', id)
      .single()

    // Tulis seluruh kolom perubahan ke ulok_submissions dalam 1 transaksi;
    // trigger trg_sync_submissions_to_child_tables otomatis menyinkronkan ke-4 tabel anak.
    const updateData: Record<string, any> = { updated_at: new Date().toISOString() }

    // Parent core fields
    if (payload.nama_lokasi !== undefined) updateData.nama_lokasi = payload.nama_lokasi
    if (payload.nama_pemegang_hak !== undefined) updateData.nama_pemegang_hak = payload.nama_pemegang_hak
    if (payload.jenis_badan_hukum !== undefined) updateData.jenis_badan_hukum = payload.jenis_badan_hukum
    if (payload.alamat_koordinat !== undefined) updateData.alamat_koordinat = payload.alamat_koordinat
    if (payload.detail_alamat !== undefined) updateData.detail_alamat = payload.detail_alamat
    if (payload.harga_sewa !== undefined) {
      updateData.harga_sewa =
        payload.harga_sewa !== null && payload.harga_sewa !== ''
          ? Math.round(Number(payload.harga_sewa))
          : null
    }
    if (payload.status !== undefined) {
      updateData.status = payload.status
      if (payload.status === 'In Review' && !currentUlok?.first_in_review_at) {
        updateData.first_in_review_at = new Date().toISOString()
      }
    }

    // Pemilik fields
    if (payload.jenis_identitas !== undefined) updateData.jenis_identitas = payload.jenis_identitas
    if (payload.nik_pemilik !== undefined) updateData.nik_pemilik = payload.nik_pemilik
    if (payload.nama_kitas !== undefined) updateData.nama_kitas = payload.nama_kitas
    if (payload.no_kk !== undefined) updateData.no_kk = payload.no_kk
    if (payload.no_buku_nikah !== undefined) updateData.no_buku_nikah = payload.no_buku_nikah
    if (payload.nama_sebelum_ganti !== undefined) updateData.nama_sebelum_ganti = payload.nama_sebelum_ganti
    if (payload.nama_sesudah_ganti !== undefined) updateData.nama_sesudah_ganti = payload.nama_sesudah_ganti
    if (payload.bentuk_objek !== undefined) updateData.bentuk_objek = payload.bentuk_objek
    if (payload.data_pribadi_lainnya !== undefined) updateData.data_pribadi_lainnya = payload.data_pribadi_lainnya
    if (payload.no_surat_kematian !== undefined) updateData.no_surat_kematian = payload.no_surat_kematian

    // Sertifikat fields
    if (payload.jenis_alas_hak !== undefined) updateData.jenis_alas_hak = payload.jenis_alas_hak
    if (payload.no_sertifikat_alas_hak !== undefined) updateData.no_sertifikat_alas_hak = payload.no_sertifikat_alas_hak
    if (payload.nama_sertifikat !== undefined) updateData.nama_sertifikat = payload.nama_sertifikat
    if (payload.luas_sertifikat !== undefined) {
      updateData.luas_sertifikat = payload.luas_sertifikat ? parseFloat(payload.luas_sertifikat) : null
    }
    if (payload.masa_berlaku !== undefined) updateData.masa_berlaku = payload.masa_berlaku || null
    if (payload.tanggal_proses !== undefined) updateData.tanggal_proses = payload.tanggal_proses || null

    // Legal fields (fix kolom tanggal_surat)
    if (payload.nama_ajb !== undefined) updateData.nama_ajb = payload.nama_ajb
    if (payload.no_ajb_lainnya !== undefined) updateData.no_ajb_lainnya = payload.no_ajb_lainnya
    if (payload.luas_ajb !== undefined) updateData.luas_ajb = payload.luas_ajb
    if (payload.no_surat_kelurahan !== undefined) updateData.no_surat_kelurahan = payload.no_surat_kelurahan
    if (payload.tanggal_surat_kelurahan !== undefined) {
      updateData.tanggal_surat = payload.tanggal_surat_kelurahan || null
    }
    if (payload.tanggal_surat !== undefined) {
      updateData.tanggal_surat = payload.tanggal_surat || null
    }

    // Jaminan fields
    if (payload.dokumen_jaminan !== undefined) {
      updateData.dokumen_jaminan = payload.dokumen_jaminan === true || payload.dokumen_jaminan === 'Ya'
    }
    if (payload.nama_jaminan !== undefined) updateData.nama_jaminan = payload.nama_jaminan
    if (payload.no_surat_jaminan !== undefined) updateData.no_surat_jaminan = payload.no_surat_jaminan
    if (payload.tanggal_jaminan !== undefined) updateData.tanggal_jaminan = payload.tanggal_jaminan || null

    const { error: parentError } = await supabase
      .from('ulok_submissions')
      .update(updateData)
      .eq('id', id)

    if (parentError) throw parentError

    // HANYA bersihkan dokumen tidak relevan jika jenis_badan_hukum BENAR-BENAR berubah
    if (
      payload.jenis_badan_hukum !== undefined &&
      currentUlok &&
      payload.jenis_badan_hukum !== currentUlok.jenis_badan_hukum
    ) {
      const newJbh = payload.jenis_badan_hukum
      const allowedIds = getAllowedChecklistIdsForJbh(newJbh)

      if (allowedIds.length > 0) {
        const { data: existingDocs } = await supabase
          .from('documents')
          .select('id, checklist_id, document_type')
          .eq('ulok_id', id)

        if (existingDocs && existingDocs.length > 0) {
          const docsToDelete: string[] = []
          const docsToRemap: Array<{ id: string; newChecklistId: number }> = []

          for (const doc of existingDocs) {
            if (doc.document_type === 'dokumen_tambahan') continue
            const mappedId = getEffectiveChecklistId({ document_type: doc.document_type }, newJbh)
            if (mappedId !== null && allowedIds.includes(mappedId)) {
              if (doc.checklist_id !== mappedId) {
                docsToRemap.push({ id: doc.id, newChecklistId: mappedId })
              }
            } else if (doc.checklist_id !== null && !allowedIds.includes(doc.checklist_id)) {
              docsToDelete.push(doc.id)
            }
          }

          await Promise.all([
            ...docsToRemap.map((item) =>
              supabase.from('documents').update({ checklist_id: item.newChecklistId }).eq('id', item.id)
            ),
            docsToDelete.length > 0
              ? supabase.from('documents').delete().in('id', docsToDelete)
              : Promise.resolve(),
          ])
        }
      }
    }

    if (
      currentUlok &&
      currentUlok.status === 'Draft' &&
      (payload.status === 'In Review' || payload.status === 'Submitted')
    ) {
      try {
        const [profileRes, staffRes] = await Promise.all([
          supabase
            .from('profiles')
            .select(`full_name, branches ( nama_cabang )`)
            .eq('id', currentUlok.admin_id)
            .single(),
          supabase.from('profiles').select('id').in('role', ['assessor', 'super_admin']),
        ])

        const adminName = profileRes.data?.full_name || 'Admin'
        const branchName = (profileRes.data?.branches as any)?.nama_cabang || 'Cabang'

        if (staffRes.data && staffRes.data.length > 0) {
          await createNotificationsBulk(
            'Usulan Baru Masuk',
            `Admin ${adminName} dari ${branchName} telah mengajukan usulan lokasi baru: "${currentUlok.nama_lokasi}".`,
            staffRes.data.map((s) => s.id),
            'submission'
          )
        }
      } catch (notifErr) {
        console.error('Gagal memicu notifikasi submission baru:', notifErr)
      }
    }

    await Promise.all([
      updateUlokProgressAndTimestamp(id),
      calculateULOKSAW(id, { skipRevalidate: true }),
    ])

    const detailRes = await getUlokDetail(id)

    revalidatePath('/admin/cabang/usulan-lokasi')
    revalidatePath('/admin/cabang')

    return { success: true, data: detailRes.data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: UPLOAD FILE USULAN LOKASI ===
export async function uploadUlokFile(ulokId: string, docType: string, formData: FormData) {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const file = formData.get('file') as File
    if (!file) throw new Error('Berkas data file fisik kosong.')

    const fileExtension = file.name.split('.').pop() || 'pdf'
    const randomString = Math.random().toString(36).substring(2, 7)
    const storagePath = `${ulokId}/${docType}-${Date.now()}-${randomString}.${fileExtension}`

    const bytes = await file.arrayBuffer()
    const buffer = Buffer.from(bytes)

    const [storageUploadRes, submissionRes] = await Promise.all([
      supabase.storage.from('dokumen-ulok').upload(storagePath, buffer, {
        contentType: file.type || 'application/octet-stream',
        upsert: true,
      }),
      supabase
        .from('ulok_submissions')
        .select('jenis_badan_hukum, status, nama_lokasi')
        .eq('id', ulokId)
        .single(),
    ])

    if (storageUploadRes.error) throw storageUploadRes.error

    const { data: { publicUrl } } = supabase.storage
      .from('dokumen-ulok')
      .getPublicUrl(storagePath)

    const submission = submissionRes.data
    let checklistId: number | null = null
    if (submission) {
      checklistId = getEffectiveChecklistId({ document_type: docType }, submission.jenis_badan_hukum)
    }

    let nextVersion = 1
    if (docType !== 'dokumen_tambahan') {
      const query = supabase
        .from('documents')
        .select('id, version')
        .eq('ulok_id', ulokId)

      if (checklistId !== null && checklistId !== undefined) {
        query.eq('checklist_id', checklistId)
      } else {
        query.eq('document_type', docType)
      }

      const { data: existingDocs } = await query

      if (existingDocs && existingDocs.length > 0) {
        const maxVersion = existingDocs.reduce((max, d) => Math.max(max, d.version || 1), 0)
        nextVersion = maxVersion + 1

        const existingIds = existingDocs.map((d) => d.id)
        await supabase.from('documents').update({ is_latest: false }).in('id', existingIds)
      }
    }

    const { error: insertError } = await supabase.from('documents').insert([
      {
        ulok_id: ulokId,
        document_type: docType,
        checklist_id: checklistId,
        file_url: publicUrl,
        uploaded_by: user.id,
        version: nextVersion,
        is_latest: true,
      },
    ])
    if (insertError) throw insertError

    if (submission && submission.status === 'Draft') {
      const { error: statusError } = await supabase
        .from('ulok_submissions')
        .update({
          status: 'In Review',
          first_in_review_at: new Date().toISOString(),
        })
        .eq('id', ulokId)

      if (statusError) {
        console.error('Gagal update status ULOK ke In Review:', statusError)
        throw new Error(`Gagal memperbarui status ke In Review: ${statusError.message}`)
      }

      try {
        const [profileRes, staffRes] = await Promise.all([
          supabase
            .from('profiles')
            .select(`full_name, branches ( nama_cabang )`)
            .eq('id', user.id)
            .single(),
          supabase.from('profiles').select('id').in('role', ['assessor', 'super_admin']),
        ])

        const adminName = profileRes.data?.full_name || 'Admin'
        const branchName = (profileRes.data?.branches as any)?.nama_cabang || 'Cabang'

        if (staffRes.data && staffRes.data.length > 0) {
          await createNotificationsBulk(
            'Usulan Baru Masuk',
            `Admin ${adminName} dari ${branchName} telah mengajukan usulan lokasi baru: "${submission.nama_lokasi || 'Usulan Lokasi'}".`,
            staffRes.data.map((s) => s.id),
            'submission'
          )
        }
      } catch (notifErr) {
        console.error('Gagal memicu notifikasi upload file ke In Review:', notifErr)
      }
    }

    await updateUlokProgressAndTimestamp(ulokId)

    revalidatePath('/admin/cabang/usulan-lokasi')
    revalidatePath('/admin/cabang')

    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: HAPUS FILE USULAN LOKASI ===
export async function deleteUlokFile(docId: string, fileUrl: string) {
  try {
    const supabase = await createClient()

    const { data: docData } = await supabase
      .from('documents')
      .select('ulok_id, checklist_id, document_type, is_latest')
      .eq('id', docId)
      .single()

    const segments = (fileUrl || '').split('/dokumen-ulok/')
    if (segments.length > 1) {
      const storageFilePath = segments[1]
      await supabase.storage.from('dokumen-ulok').remove([storageFilePath])
    }

    const { error: dbError } = await supabase.from('documents').delete().eq('id', docId)
    if (dbError) throw dbError

    if (docData) {
      const { ulok_id, checklist_id, document_type, is_latest } = docData

      if (is_latest && document_type !== 'dokumen_tambahan') {
        const query = supabase.from('documents').select('id').eq('ulok_id', ulok_id)

        if (checklist_id !== null && checklist_id !== undefined) {
          query.eq('checklist_id', checklist_id)
        } else {
          query.eq('document_type', document_type)
        }

        const { data: prevDocs } = await query.order('version', { ascending: false }).limit(1)

        if (prevDocs && prevDocs.length > 0) {
          await supabase.from('documents').update({ is_latest: true }).eq('id', prevDocs[0].id)
        }
      }

      if (ulok_id) {
        await updateUlokProgressAndTimestamp(ulok_id)
      }
    }

    revalidatePath('/admin/cabang/usulan-lokasi')
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: AMBIL KOMENTAR ===
export async function getComments(ulokId: string) {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('comments')
      .select(`
        *,
        profiles:user_id (
          id,
          full_name,
          role
        )
      `)
      .eq('ulok_id', ulokId)
      .order('created_at', { ascending: true })

    if (error) throw error
    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: BUAT KOMENTAR BARU ===
export async function createComment(ulokId: string, userId: string, message: string) {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('comments')
      .insert([
        {
          ulok_id: ulokId,
          user_id: userId,
          message: message,
        },
      ])
      .select()
      .single()

    if (error) throw error

    try {
      const [profileRes, ulokRes] = await Promise.all([
        supabase.from('profiles').select('role, full_name').eq('id', userId).single(),
        supabase.from('ulok_submissions').select('admin_id, nama_lokasi').eq('id', ulokId).single(),
      ])

      const profile = profileRes.data
      const ulok = ulokRes.data

      if (profile && ulok) {
        if (profile.role === 'assessor') {
          await createNotification(
            'Komentar Baru dari Assessor',
            `Assessor ${profile.full_name} memberikan komentar pada usulan "${ulok.nama_lokasi}": "${message}"`,
            ulok.admin_id,
            'comment'
          )
        } else if (profile.role === 'admin_cabang') {
          const { data: assessors } = await supabase
            .from('profiles')
            .select('id')
            .eq('role', 'assessor')

          if (assessors && assessors.length > 0) {
            await createNotificationsBulk(
              'Balasan Komentar Cabang',
              `Admin Cabang ${profile.full_name} membalas komentar pada usulan "${ulok.nama_lokasi}": "${message}"`,
              assessors.map((ass) => ass.id),
              'comment'
            )
          }
        }
      }
    } catch (notifErr) {
      console.error('Gagal memicu notifikasi komentar baru:', notifErr)
    }

    revalidatePath('/admin/cabang/feedback')
    revalidatePath('/admin/assessor/histori')

    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: AMBIL NOTIFIKASI CABANG ===
export async function getNotificationsAction(_userId?: string | null) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data, error } = await supabase
      .from('notifications')
      .select('id, title, message, is_read, created_at, category, user_id')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })

    if (error) throw error
    return { success: true, data: data || [] }
  } catch (error: any) {
    return { success: false, error: error.message, data: [] }
  }
}
