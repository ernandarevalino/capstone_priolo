import { unstable_cache } from 'next/cache'
import { createClient } from '@supabase/supabase-js'

function getAdminReadClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export const getCachedChecklistMaster = unstable_cache(
  async () => {
    const supabase = getAdminReadClient()
    const { data, error } = await supabase
      .from('checklist_master')
      .select('id, jenis_badan_hukum, nama_dokumen, is_negotiable')
      .lte('id', 65)
      .order('id', { ascending: true })
    if (error) throw error
    return data || []
  },
  ['priolo-checklist-master-v2'],
  { revalidate: 3600 }
)

export const getCachedBranches = unstable_cache(
  async () => {
    const supabase = getAdminReadClient()
    const { data, error } = await supabase
      .from('branches')
      .select('id, nama_cabang, kabupaten_kota, provinsi')
      .order('id', { ascending: true })
    if (error) throw error
    return data || []
  },
  ['priolo-branches-v1'],
  { revalidate: 3600 }
)

