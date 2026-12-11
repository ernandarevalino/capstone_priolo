import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

function getRoleHome(role: string | null | undefined): string {
  if (role === 'super_admin') return '/admin/super-admin'
  if (role === 'assessor') return '/admin/assessor'
  if (role === 'admin_cabang') return '/admin/cabang'
  return '/login'
}

export async function proxy(request: NextRequest) {
  // Skip Server Action POSTs (each Server Action validates auth directly)
  if (request.headers.has('next-action')) {
    return NextResponse.next()
  }

  // Skip background <Link> prefetches when auth cookie exists to avoid redundant network RTTs
  const isPrefetch =
    request.headers.has('next-router-prefetch') ||
    request.headers.get('purpose') === 'prefetch'
  const hasAuthCookie = request.cookies
    .getAll()
    .some((c) => c.name.startsWith('sb-') && c.name.includes('-auth-token'))

  if (isPrefetch && hasAuthCookie) {
    return NextResponse.next()
  }

  const { pathname } = request.nextUrl

  // Fast exit for unauthenticated visitor on /login without any Supabase cookie
  if (pathname === '/login' && !hasAuthCookie) {
    return NextResponse.next()
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    if (pathname.startsWith('/admin')) {
      const loginUrl = request.nextUrl.clone()
      loginUrl.pathname = '/login'
      loginUrl.search = ''
      return NextResponse.redirect(loginUrl)
    }
    return supabaseResponse
  }

  let role: string | undefined = user.user_metadata?.role
  if (!role) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    role = profile?.role
  }

  const expectedHome = getRoleHome(role)

  if (pathname === '/login') {
    const redirectUrl = request.nextUrl.clone()
    redirectUrl.pathname = expectedHome
    redirectUrl.search = ''
    return NextResponse.redirect(redirectUrl)
  }

  if (
    (pathname.startsWith('/admin/super-admin') && role !== 'super_admin') ||
    (pathname.startsWith('/admin/assessor') && role !== 'assessor') ||
    (pathname.startsWith('/admin/cabang') && role !== 'admin_cabang')
  ) {
    const redirectUrl = request.nextUrl.clone()
    redirectUrl.pathname = expectedHome
    redirectUrl.search = ''
    return NextResponse.redirect(redirectUrl)
  }

  return supabaseResponse
}

export const config = {
  matcher: ['/admin/:path*', '/login'],
}

