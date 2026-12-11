'use server'

import { createClient as createServerClient } from '@/utils/supabase/server'
import { createClient } from '@supabase/supabase-js'
import { getCachedBranches } from '@/utils/masterCache'

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!serviceKey || serviceKey.trim() === '') {
    throw new Error('Kritikal: SUPABASE_SERVICE_ROLE_KEY kosong atau tidak terbaca oleh Server!')
  }

  return createClient(url!, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  })
}

async function requireSuperAdmin() {
  const supabase = await createServerClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) {
    throw new Error('Unauthorized: Silakan login kembali.')
  }

  if (user.user_metadata?.role === 'super_admin') {
    return user
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single()

  if (profile?.role !== 'super_admin') {
    throw new Error('Forbidden: Hanya Super Admin yang diizinkan melakukan aksi ini.')
  }

  return user
}

interface GetUsersParams {
  role: 'admin_cabang' | 'assessor'
  search?: string
  page?: number
  limit?: number
  branchFilter?: string
}

// === ACTIONS: BUAT NOTIFIKASI SISTEM (SINGLE / BULK) ===
export async function createNotification(
  title: string,
  message: string,
  userId: string | null = null,
  category: string = 'system'
) {
  try {
    const supabaseAdmin = getSupabaseAdmin()
    if (userId) {
      const { error } = await supabaseAdmin
        .from('notifications')
        .insert([{ title, message, user_id: userId, category }])
      if (error) throw error
    } else {
      const { data: superAdmins, error } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('role', 'super_admin')
      if (error) throw error

      if (superAdmins && superAdmins.length > 0) {
        const inserts = superAdmins.map((admin) => ({
          title,
          message,
          user_id: admin.id,
          category,
        }))
        const { error: insertErr } = await supabaseAdmin.from('notifications').insert(inserts)
        if (insertErr) throw insertErr
      }
    }
  } catch (err) {
    console.error('Gagal mencatat log notifikasi ke database:', err)
  }
}

export async function createNotificationsBulk(
  title: string,
  message: string,
  userIds: string[],
  category: string = 'system'
) {
  if (!userIds || userIds.length === 0) return
  try {
    const supabaseAdmin = getSupabaseAdmin()
    const uniqueIds = Array.from(new Set(userIds.filter(Boolean)))
    const rows = uniqueIds.map((uid) => ({
      title,
      message,
      user_id: uid,
      category,
    }))
    const { error } = await supabaseAdmin.from('notifications').insert(rows)
    if (error) throw error
  } catch (err) {
    console.error('Gagal mencatat bulk notifikasi:', err)
  }
}

// === ACTIONS: AMBIL NOTIFIKASI ===
export async function getNotificationsAction(_userId: string | null = null) {
  try {
    const supabase = await createServerClient()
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

// === ACTIONS: AMBIL + TANDAI DIBACA DALAM 1 REQUEST ===
export async function getAndMarkNotificationsAction() {
  try {
    const supabase = await createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { data, error } = await supabase
      .from('notifications')
      .select('id, title, message, is_read, created_at, category, user_id')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
    if (error) throw error

    const hasUnread = (data || []).some((n) => !n.is_read)
    if (hasUnread) {
      await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('user_id', user.id)
        .eq('is_read', false)
    }

    return { success: true, data: data || [] }
  } catch (error: any) {
    return { success: false, error: error.message, data: [] }
  }
}

// === ACTIONS: HAPUS 1 NOTIFIKASI ===
export async function deleteNotificationAction(id: number) {
  try {
    const supabase = await createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized')

    const { error } = await supabase
      .from('notifications')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id)
    if (error) throw error
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: HAPUS SEMUA NOTIFIKASI USER (BULK 1 QUERY) ===
export async function deleteAllNotificationsAction() {
  try {
    const supabase = await createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized')

    const { error } = await supabase
      .from('notifications')
      .delete()
      .eq('user_id', user.id)
    if (error) throw error
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: TANDAI SEMUA NOTIFIKASI SEBAGAI DIBACA ===
export async function markAllNotificationsAsReadAction(_userId: string | null = null) {
  try {
    const supabase = await createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) throw new Error('Unauthorized: Silakan login kembali')

    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', user.id)
      .eq('is_read', false)
    if (error) throw error
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: AMBIL USERS BERDASARKAN ROLE ===
export async function getUsersByRoleAction({
  role,
  search = '',
  page = 1,
  limit = 7,
  branchFilter = '',
}: GetUsersParams) {
  try {
    await requireSuperAdmin()
    const supabaseAdmin = getSupabaseAdmin()
    const from = (page - 1) * limit
    const to = from + limit - 1

    let query = supabaseAdmin
      .from('profiles')
      .select(
        `
        id,
        full_name,
        nik,
        role,
        created_at,
        avatar_url,
        branch_id,
        branches (
          id,
          nama_cabang,
          kabupaten_kota,
          provinsi
        )
      `,
        { count: 'exact' }
      )
      .eq('role', role)

    if (branchFilter) {
      query = query.eq('branch_id', parseInt(branchFilter))
    }

    if (search) {
      query = query.or(`full_name.ilike.%${search}%,nik.ilike.%${search}%`)
    }

    const [profilesRes, authListRes] = await Promise.all([
      query.order('created_at', { ascending: false }).range(from, to),
      supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
    ])

    if (profilesRes.error) throw profilesRes.error

    const emailMap = new Map<string, string>()
    for (const au of authListRes.data?.users || []) {
      if (au.email) emailMap.set(au.id, au.email)
    }

    const enriched = (profilesRes.data || []).map((u: any) => ({
      ...u,
      email: emailMap.get(u.id) || `${u.nik}@alfamidi.com`,
    }))

    const count = profilesRes.count || 0
    return {
      success: true,
      data: enriched,
      totalCount: count,
      totalPages: Math.ceil(count / limit),
    }
  } catch (error: any) {
    return { success: false, error: error.message, data: [], totalCount: 0, totalPages: 0 }
  }
}

// === ACTIONS: AMBIL SEMUA CABANG (CACHED) ===
export async function getAllBranchesAction() {
  try {
    await requireSuperAdmin()
    const data = await getCachedBranches()
    return { success: true, data }
  } catch (error: any) {
    return { success: false, error: error.message, data: [] }
  }
}

// === ACTIONS: AMBIL STATISTIK DASHBOARD (PARALEL) ===
export async function getDashboardStatsAction() {
  try {
    await requireSuperAdmin()
    const supabaseAdmin = getSupabaseAdmin()
    const [cabangRes, assessorRes, ulokRes] = await Promise.all([
      supabaseAdmin.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'admin_cabang'),
      supabaseAdmin.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'assessor'),
      supabaseAdmin.from('ulok_submissions').select('*', { count: 'exact', head: true }),
    ])

    if (cabangRes.error || assessorRes.error || ulokRes.error) {
      throw new Error('Gagal mengambil data statistik dashboard')
    }

    return {
      success: true,
      stats: {
        adminCabang: cabangRes.count || 0,
        assessor: assessorRes.count || 0,
        totalUlok: ulokRes.count || 0,
      },
    }
  } catch (error: any) {
    return { success: false, error: error.message, stats: { adminCabang: 0, assessor: 0, totalUlok: 0 } }
  }
}

// === ACTIONS: LOADER DASHBOARD SUPER ADMIN DALAM 1 REQUEST ===
export async function getSuperAdminDashboardDataAction() {
  try {
    const user = await requireSuperAdmin()
    const supabaseAdmin = getSupabaseAdmin()

    const [cabangRes, assessorRes, ulokRes, notifRes] = await Promise.all([
      supabaseAdmin.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'admin_cabang'),
      supabaseAdmin.from('profiles').select('*', { count: 'exact', head: true }).eq('role', 'assessor'),
      supabaseAdmin.from('ulok_submissions').select('*', { count: 'exact', head: true }),
      supabaseAdmin
        .from('notifications')
        .select('id, title, message, is_read, created_at, category, user_id')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(6),
    ])

    if (cabangRes.error || assessorRes.error || ulokRes.error) {
      throw new Error('Gagal mengambil data statistik dashboard')
    }

    return {
      success: true,
      stats: {
        adminCabang: cabangRes.count || 0,
        assessor: assessorRes.count || 0,
        totalUlok: ulokRes.count || 0,
      },
      notifications: notifRes.data || [],
    }
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
      stats: { adminCabang: 0, assessor: 0, totalUlok: 0 },
      notifications: [],
    }
  }
}

interface CreateUserParams {
  password: string
  fullName: string
  nik: string
  role: 'admin_cabang' | 'assessor'
  branchId?: number | null
}

// === ACTIONS: TAMBAH USER BARU ===
export async function createUserAction({ password, fullName, nik, role, branchId }: CreateUserParams) {
  try {
    await requireSuperAdmin()
    const supabaseAdmin = getSupabaseAdmin()
    const cleanNik = nik.trim()
    const { data: existingNik, error: checkError } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('nik', cleanNik)
      .maybeSingle()
    if (checkError) throw checkError

    if (existingNik) {
      return { success: false, error: `NIK ${cleanNik} sudah terdaftar di sistem!` }
    }

    const generatedEmail = `${cleanNik}@alfamidi.com`

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: generatedEmail,
      password: password,
      email_confirm: true,
      user_metadata: { role },
    })

    if (authError) {
      throw new Error(`Gagal membuat user auth: ${authError.message}`)
    }
    if (!authData.user) throw new Error('Gagal membuat kredensial auth user baru.')

    const { error: profileError } = await supabaseAdmin.from('profiles').insert([
      {
        id: authData.user.id,
        full_name: fullName.trim(),
        nik: cleanNik,
        role: role,
        branch_id: branchId || null,
      },
    ])

    if (profileError) {
      const { error: deleteAuthErr } = await supabaseAdmin.auth.admin.deleteUser(authData.user.id)
      if (deleteAuthErr) {
        console.error('Gagal melakukan rollback auth user:', deleteAuthErr.message)
      }
      throw profileError
    }

    const roleLabel = role === 'admin_cabang' ? 'Admin Cabang' : 'Assessor'
    await createNotification(
      'Pengguna Baru Terdaftar',
      `Berhasil menambahkan ${roleLabel} baru atas nama ${fullName.trim()} (NIK: ${cleanNik}).`
    )
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

interface UpdateUserParams {
  id: string
  fullName: string
  nik: string
  deleteAvatar: boolean
  branchId?: number | null
  password?: string
}

// === ACTIONS: UPDATE USER DATA (MENGGUNAKAN ADMIN CLIENT AGAR TIDAK TERBLOKIR RLS) ===
export async function updateUserAction({
  id,
  fullName,
  nik,
  deleteAvatar,
  branchId,
  password,
}: UpdateUserParams) {
  try {
    await requireSuperAdmin()
    const supabaseAdmin = getSupabaseAdmin()
    const cleanNik = nik.trim()

    const { data: existingUser, error: fetchError } = await supabaseAdmin
      .from('profiles')
      .select('full_name, nik, role, branch_id')
      .eq('id', id)
      .single()

    if (fetchError || !existingUser) throw new Error('Data pengguna tidak ditemukan.')

    if (cleanNik !== existingUser.nik) {
      const { data: duplicateNik } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('nik', cleanNik)
        .neq('id', id)
        .maybeSingle()
      if (duplicateNik) {
        return {
          success: false,
          error: `Gagal ubah data! NIK ${cleanNik} sudah digunakan oleh karyawan lain.`,
        }
      }
    }

    const authUpdatePayload: Record<string, any> = {}

    if (cleanNik !== existingUser.nik) {
      authUpdatePayload.email = `${cleanNik}@alfamidi.com`
    }
    if (password && password.trim() !== '') {
      authUpdatePayload.password = password.trim()
    }

    if (Object.keys(authUpdatePayload).length > 0) {
      const { error: authUpdateError } = await supabaseAdmin.auth.admin.updateUserById(
        id,
        authUpdatePayload
      )
      if (authUpdateError) {
        throw new Error(`Gagal menyelaraskan kredensial login baru: ${authUpdateError.message}`)
      }
    }

    const updatePayload: Record<string, any> = {}

    if (fullName.trim() !== existingUser.full_name) {
      updatePayload.full_name = fullName.trim()
    }
    if (cleanNik !== existingUser.nik) {
      updatePayload.nik = cleanNik
    }
    if (deleteAvatar) {
      updatePayload.avatar_url = null
    }
    if (branchId !== undefined && branchId !== existingUser.branch_id) {
      updatePayload.branch_id = branchId || null
    }

    if (Object.keys(updatePayload).length === 0 && !authUpdatePayload.password) {
      return { success: true }
    }

    if (Object.keys(updatePayload).length > 0) {
      const { error } = await supabaseAdmin
        .from('profiles')
        .update(updatePayload)
        .eq('id', id)

      if (error) throw error
    }

    const roleLabel = existingUser.role === 'admin_cabang' ? 'Admin Cabang' : 'Assessor'
    const passwordMsg = password && password.trim() !== '' ? ' dan kata sandi' : ''
    await Promise.all([
      createNotification(
        'Pembaruan Data Pengguna',
        `Profil${passwordMsg} ${roleLabel} dengan NIK ${cleanNik} telah berhasil diperbarui.`
      ),
      createNotification(
        'Akun Diperbarui Super Admin',
        'Data profil atau kredensial akun Anda telah disesuaikan oleh Super Admin.',
        id,
        'profile'
      ),
    ])
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}

// === ACTIONS: HAPUS USER (DENGAN PENGECEKAN RELASI FK AMAN) ===
export async function deleteUserAction(id: string) {
  try {
    await requireSuperAdmin()
    const supabaseAdmin = getSupabaseAdmin()

    const [userRes, ulokCountRes, docCountRes] = await Promise.all([
      supabaseAdmin.from('profiles').select('full_name, nik, role').eq('id', id).single(),
      supabaseAdmin.from('ulok_submissions').select('id', { count: 'exact', head: true }).eq('admin_id', id),
      supabaseAdmin.from('documents').select('id', { count: 'exact', head: true }).eq('uploaded_by', id),
    ])

    if (userRes.error || !userRes.data) throw new Error('Data pengguna tidak ditemukan.')

    if ((ulokCountRes.count || 0) > 0) {
      return {
        success: false,
        error: `Akun tidak dapat dihapus karena masih tercatat sebagai pembuat ${ulokCountRes.count} berkas Usulan Lokasi (ULOK). Hapus berkas ULOK terkait terlebih dahulu.`,
      }
    }

    if ((docCountRes.count || 0) > 0) {
      return {
        success: false,
        error: `Akun tidak dapat dihapus karena masih tercatat mengunggah ${docCountRes.count} dokumen ULOK aktif.`,
      }
    }

    // Bersihkan komentar & notifikasi milik user sebelum menghapus profil & akun auth
    await Promise.all([
      supabaseAdmin.from('comments').delete().eq('user_id', id),
      supabaseAdmin.from('notifications').delete().eq('user_id', id),
    ])

    const { error: profileErr } = await supabaseAdmin.from('profiles').delete().eq('id', id)
    if (profileErr) throw profileErr

    const { error: authErr } = await supabaseAdmin.auth.admin.deleteUser(id)
    if (authErr) {
      throw new Error(`Gagal menghapus user auth: ${authErr.message}`)
    }

    const userTarget = userRes.data
    const roleLabel = userTarget.role === 'admin_cabang' ? 'Admin Cabang' : 'Assessor'
    await createNotification(
      'Penghapusan Akun Pengguna',
      `Akun ${roleLabel} bernama ${userTarget.full_name} (NIK: ${userTarget.nik}) telah dihapus permanen.`
    )

    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message }
  }
}
