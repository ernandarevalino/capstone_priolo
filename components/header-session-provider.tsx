'use client'

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react'
import { getHeaderSessionAction, getUnreadNotificationCountAction } from '@/actions/auth'
import { supabase } from '@/lib/supabaseClient'

interface HeaderSessionContextValue {
  profile: any | null
  unreadCount: number
  isLoaded: boolean
  clearUnread: () => void
  decrementUnread: (amount?: number) => void
  updateAvatar: (avatarUrl: string | null) => void
  updateFullName: (fullName: string) => void
  refreshSession: () => Promise<void>
}

const HeaderSessionContext = createContext<HeaderSessionContextValue>({
  profile: null,
  unreadCount: 0,
  isLoaded: false,
  clearUnread: () => {},
  decrementUnread: () => {},
  updateAvatar: () => {},
  updateFullName: () => {},
  refreshSession: async () => {},
})

export function HeaderSessionProvider({
  children,
  initialProfile = null,
  initialUnreadCount = 0,
}: {
  children: React.ReactNode
  initialProfile?: any | null
  initialUnreadCount?: number
}) {
  const [profile, setProfile] = useState<any | null>(initialProfile)
  const [unreadCount, setUnreadCount] = useState<number>(initialUnreadCount)
  const [isLoaded, setIsLoaded] = useState<boolean>(!!initialProfile)

  const refreshSession = useCallback(async () => {
    const res = await getHeaderSessionAction()
    if (res.success && res.profile) {
      setProfile(res.profile)
      setUnreadCount(res.unreadCount)
      setIsLoaded(true)
    }
  }, [])

  const refreshUnreadOnly = useCallback(async () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    const res = await getUnreadNotificationCountAction()
    if (res.success) {
      setUnreadCount(res.unreadCount)
    }
  }, [])

  useEffect(() => {
    if (!initialProfile) {
      refreshSession()
    }
  }, [initialProfile, refreshSession])

  useEffect(() => {
    const userId = profile?.id
    if (!userId) return

    const channel = supabase
      .channel(`header-notifications-${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          refreshUnreadOnly()
        }
      )
      .subscribe()

    const intervalId = setInterval(refreshUnreadOnly, 30000)

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshUnreadOnly()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      clearInterval(intervalId)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      supabase.removeChannel(channel)
    }
  }, [profile?.id, refreshUnreadOnly])

  const clearUnread = useCallback(() => setUnreadCount(0), [])
  const decrementUnread = useCallback(
    (amount = 1) => setUnreadCount((prev) => Math.max(0, prev - amount)),
    []
  )
  const updateAvatar = useCallback(
    (avatarUrl: string | null) =>
      setProfile((prev: any) => (prev ? { ...prev, avatar_url: avatarUrl } : prev)),
    []
  )
  const updateFullName = useCallback(
    (fullName: string) =>
      setProfile((prev: any) => (prev ? { ...prev, full_name: fullName } : prev)),
    []
  )

  return (
    <HeaderSessionContext.Provider
      value={{
        profile,
        unreadCount,
        isLoaded,
        clearUnread,
        decrementUnread,
        updateAvatar,
        updateFullName,
        refreshSession,
      }}
    >
      {children}
    </HeaderSessionContext.Provider>
  )
}

export function useHeaderSession() {
  return useContext(HeaderSessionContext)
}

