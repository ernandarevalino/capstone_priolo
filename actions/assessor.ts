'use server'

import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import { createNotification } from '@/actions/superadmin'
import { calculateULOKSAW } from '@/actions/saw'
import { updateUlokProgressAndTimestamp } from './pengelompokan'
import { calculateProgress } from '@/utils/progress'

function mapAssessorSubmissions(rawData: any[]) {
  return (rawData || []).map((item: any) => {
    const sortedDocs = (item.documents || []).sort((a: any, b: any) => {
      if (a.is_latest !== b.is_latest) return a.is_latest ? -1 : 1
      return (
        (b.version || 1) - (a.version || 1) ||
        new Date(b.uploaded_at).getTime() - new Date(a.uploaded_at).getTime()
      )
    })
    const { numerator, denominator, persentase } = calculateProgress(item, sortedDocs)
    return {
      ...item,
      ...(item.metode_saw || {}),
      documents: sortedDocs,
      numerator,
      denominator,
      persentase,
    }
  })
}

export async function getAssessorSubmissions() {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data: rawData, error } = await supabase
      .from('ulok_submissions')
      .select(`
        *,
        profiles:admin_id (
          full_name,
          branches:branch_id (
            nama_cabang
          )
        ),
        ulok_pemilik(*),
        ulok_sertifikat(*),
        ulok_legal(*),
        ulok_jaminan(*),
        documents (*),
        metode_saw(*)
      `)
      .not('status', 'eq', 'Draft')
      .order('created_at', { ascending: false })

    if (error) throw error

    return { success: true, data: mapAssessorSubmissions(rawData || []) }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: LOADER DASHBOARD ASSESSOR DALAM 1 REQUEST PARALEL ===
export async function getAssessorDashboardData() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const [profileRes, subRes] = await Promise.all([
      supabase.from('profiles').select('full_name').eq('id', user.id).single(),
      supabase
        .from('ulok_submissions')
        .select(`
          *,
          profiles:admin_id (
            full_name,
            branches:branch_id (
              nama_cabang
            )
          ),
          ulok_pemilik(*),
          ulok_sertifikat(*),
          ulok_legal(*),
          ulok_jaminan(*),
          documents (*),
          metode_saw(*)
        `)
        .not('status', 'eq', 'Draft')
        .order('created_at', { ascending: false }),
    ])

    if (subRes.error) throw subRes.error

    return {
      success: true,
      fullName: profileRes.data?.full_name || 'Assessor',
      submissions: mapAssessorSubmissions(subRes.data || []),
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
      fullName: 'Assessor',
      submissions: [],
    }
  }
}

// === ACTIONS: LOADER HALAMAN REVIEW & PENILAIAN ASSESSOR DALAM 1 REQUEST PARALEL ===
export async function getAssessorReviewPageData(
  ulokId: string,
  options?: { includeComments?: boolean; includeDocs?: boolean; touchReviewedAt?: boolean }
) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const nowIso = new Date().toISOString()

    const [profileRes, detailRes, commentsRes, docsRes] = await Promise.all([
      supabase.from('profiles').select('id, full_name, role').eq('id', user.id).single(),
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
    ])

    if (detailRes.error || !detailRes.data) {
      throw new Error(detailRes.error?.message || 'Data usulan tidak ditemukan')
    }

    const rawData: any = detailRes.data
    let lastReviewedAt = rawData.last_reviewed_at

    if (options?.touchReviewedAt && profileRes.data?.role === 'assessor') {
      lastReviewedAt = nowIso
      await supabase
        .from('ulok_submissions')
        .update({ last_reviewed_at: nowIso })
        .eq('id', ulokId)
    }

    const sawData = Array.isArray(rawData.metode_saw)
      ? rawData.metode_saw[0] || {}
      : rawData.metode_saw || {}

    const flattenedDetail = {
      ...rawData,
      ...(rawData.ulok_pemilik || {}),
      ...(rawData.ulok_sertifikat || {}),
      ...(rawData.ulok_legal || {}),
      ...(rawData.ulok_jaminan || {}),
      ...sawData,
      last_reviewed_at: lastReviewedAt,
    }

    return {
      success: true,
      userId: user.id,
      profile: profileRes.data || null,
      detail: flattenedDetail,
      comments: commentsRes.data || [],
      documents: docsRes.data || [],
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
      userId: null,
      profile: null,
      detail: null,
      comments: [],
      documents: [],
    }
  }
}

export async function updateUlokStatus(id: string, newStatus: string) {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data: ulok } = await supabase
      .from('ulok_submissions')
      .select('admin_id, nama_lokasi, first_in_review_at, created_at')
      .eq('id', id)
      .single()

    const updatePayload: Record<string, any> = {
      status: newStatus,
      updated_at: new Date().toISOString(),
    }
    if (newStatus === 'Approved') {
      updatePayload.approved_at = new Date().toISOString()
    }

    if (['Approved', 'Revisi', 'Rejected'].includes(newStatus)) {
      if (ulok && !ulok.first_in_review_at) {
        updatePayload.first_in_review_at = ulok.created_at || new Date().toISOString()
      }
    } else if (newStatus === 'In Review') {
      if (ulok && !ulok.first_in_review_at) {
        updatePayload.first_in_review_at = new Date().toISOString()
      }
    }

    const { error } = await supabase
      .from('ulok_submissions')
      .update(updatePayload)
      .eq('id', id)

    if (error) throw error

    await Promise.all([
      calculateULOKSAW(id, { skipRevalidate: true }),
      ulok
        ? createNotification(
            'Status Usulan Diperbarui',
            `Status usulan lokasi "${ulok.nama_lokasi}" Anda telah diperbarui menjadi "${newStatus}".`,
            ulok.admin_id,
            'submission'
          )
        : Promise.resolve(),
    ])

    revalidatePath('/admin/assessor')
    revalidatePath('/admin/assessor/pengelompokan')
    revalidatePath('/admin/assessor/histori')
    revalidatePath('/admin/cabang/usulan-lokasi')

    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function getAssessorHistoriSubmissions() {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data: rawData, error } = await supabase
      .from('ulok_submissions')
      .select(`
        *,
        profiles:admin_id (
          full_name,
          branches:branch_id (
            nama_cabang
          )
        ),
        comments (
          *,
          profiles:user_id (
            full_name,
            role
          )
        ),
        metode_saw(*)
      `)
      .not('status', 'eq', 'Draft')
      .order('created_at', { ascending: false })

    if (error) throw error

    const data = (rawData || []).map((item: any) => ({
      ...item,
      ...(item.metode_saw || {}),
    }))

    const filteredData =
      data?.filter((submission: any) =>
        (submission.comments || []).some((comment: any) => comment.user_id === user.id)
      ) || []

    return { success: true, data: filteredData }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function toggleDocumentVerification(documentId: string, currentStatus: boolean) {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data, error } = await supabase
      .from('documents')
      .update({ is_verified: !currentStatus })
      .eq('id', documentId)
      .select()
      .single()

    if (error) throw error

    if (data && data.ulok_id) {
      await Promise.all([
        updateUlokProgressAndTimestamp(data.ulok_id),
        calculateULOKSAW(data.ulok_id, { skipRevalidate: true }),
      ])
    }

    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

export async function getNotificationsAction(_userId: string | null = null) {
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

export async function updateLastReviewedTimestamp(ulokId: string) {
  try {
    const supabase = await createClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const isAssessorMeta = user.user_metadata?.role === 'assessor'
    if (!isAssessorMeta) {
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .single()

      if (profileError || !profile) {
        throw new Error('Gagal memuat profil pengguna')
      }

      if (profile.role !== 'assessor') {
        return { success: false, error: 'Unauthorized: Hanya assessor yang dapat memperbarui timestamp' }
      }
    }

    const { error: updateError } = await supabase
      .from('ulok_submissions')
      .update({ last_reviewed_at: new Date().toISOString() })
      .eq('id', ulokId)

    if (updateError) throw updateError

    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}
