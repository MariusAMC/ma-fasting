import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Pencil, Play, Plus, Square, Trash2 } from 'lucide-react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { isSupabaseConfigured, supabase } from './lib/supabaseClient'
import './App.css'

const HOUR = 60 * 60 * 1000
const APP_STORAGE_KEY = 'maFasting:v2'
const CLOUD_TABLE = 'user_data'
const DEFAULT_UPDATED_AT = '1970-01-01T00:00:00.000Z'

const GOALS = [
  { id: '16', label: '16h', hours: 16 },
  { id: '18', label: '18h', hours: 18 },
  { id: '20', label: '20h', hours: 20 },
  { id: 'omad', label: 'OMAD', hours: 23 },
]

const PROFILE_DEFS = [
  { id: 'real', name: 'Real', type: 'real' },
  { id: 'test', name: 'Test', type: 'test' },
]

const LEGACY_STORAGE_KEYS = {
  activeStart: 'ma-fasting-active-start',
  goal: 'ma-fasting-goal',
  sessions: 'ma-fasting-sessions',
  weights: 'ma-fasting-weights',
}

const panelMotion = {
  initial: { opacity: 0, y: 18 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.45, ease: 'easeOut' },
}

function readJson(key, fallback) {
  try {
    const value = localStorage.getItem(key)
    return value ? JSON.parse(value) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value))
}

function getIsoNow() {
  return new Date().toISOString()
}

function getTimestampMs(value) {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function formatTimer(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
}

function formatDuration(ms) {
  const totalMinutes = Math.max(0, Math.round(ms / 60000))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${hours}h ${pad(minutes)}m`
}

function formatHours(ms) {
  return (ms / HOUR).toFixed(1)
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function formatClockTime(value) {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function formatChartDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(new Date(value))
}

function isSameDay(firstMs, secondMs) {
  const first = new Date(firstMs)
  const second = new Date(secondMs)

  return (
    first.getFullYear() === second.getFullYear() &&
    first.getMonth() === second.getMonth() &&
    first.getDate() === second.getDate()
  )
}

function isNextDay(targetMs, currentMs) {
  const tomorrow = new Date(currentMs)
  tomorrow.setDate(tomorrow.getDate() + 1)

  return isSameDay(targetMs, tomorrow.getTime())
}

function createId() {
  return crypto.randomUUID()
}

function getTimeMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null

  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeActiveFastStart(value) {
  const ms = getTimeMs(value)
  return ms && ms > 0 ? ms : null
}

function toDateTimeInputValue(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''

  const localTime = date.getTime() - date.getTimezoneOffset() * 60000
  return new Date(localTime).toISOString().slice(0, 19)
}

function goalFromSession(session) {
  const goalHours = Number(session.goalHours)
  const goalById = GOALS.find((goal) => goal.id === session.goalId)
  const goalByHours = GOALS.find((goal) => goal.hours === goalHours)
  const goalByLabel = GOALS.find((goal) => goal.label === session.goalLabel)

  return goalById || goalByHours || goalByLabel || GOALS[0]
}

function getGoal(goalId) {
  return GOALS.find((goal) => goal.id === goalId) || GOALS[0]
}

function normalizeGoalId(value) {
  return GOALS.some((goal) => goal.id === value) ? value : GOALS[0].id
}

function createStableLegacyId(startMs, endMs, index) {
  return `session-${startMs || 'start'}-${endMs || 'end'}-${index}`
}

function getSessionDurationMs(session) {
  const startMs = Date.parse(session.startAt)
  const endMs = Date.parse(session.endAt)
  return Number.isFinite(startMs) && Number.isFinite(endMs)
    ? Math.max(0, endMs - startMs)
    : 0
}

function buildSession({ id, startMs, endMs, goal, note = '' }) {
  const durationMs = Math.max(0, endMs - startMs)
  const cleanNote = String(note).trim()

  return {
    id,
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    goalId: goal.id,
    goalLabel: goal.label,
    goalHours: goal.hours,
    durationHours: Number((durationMs / HOUR).toFixed(2)),
    note: cleanNote,
  }
}

function sortSessionsDesc(entries) {
  return [...entries].sort(
    (a, b) => Date.parse(b.endAt) - Date.parse(a.endAt),
  )
}

function normalizeSession(session, index) {
  const goal = goalFromSession(session)
  const durationMs = Number(session.durationMs) || 0
  const rawEndMs = getTimeMs(session.endAt ?? session.end)
  const rawStartMs = getTimeMs(session.startAt ?? session.start)
  const endMs = rawEndMs ?? rawStartMs ?? durationMs
  const startMs = rawStartMs ?? Math.max(0, endMs - durationMs)

  return buildSession({
    id: session.id || createStableLegacyId(startMs, endMs, index),
    startMs,
    endMs,
    goal,
    note: session.note,
  })
}

function getWeightValue(entry) {
  return Number(entry?.weightKg ?? entry?.value ?? entry?.weight ?? entry)
}

function getWeightDate(entry) {
  return entry?.createdAt ?? entry?.date ?? entry?.loggedAt
}

function buildWeightEntry({ id, weightKg, dateMs }) {
  const value = Number(weightKg.toFixed(1))
  const date = new Date(dateMs).toISOString()

  return {
    id,
    weightKg: value,
    value,
    weight: value,
    createdAt: date,
    date,
  }
}

function normalizeWeight(entry, index) {
  const weight = getWeightValue(entry)
  if (!Number.isFinite(weight) || weight <= 0) return null

  const rawDate = getWeightDate(entry)
  const parsedDate = Date.parse(rawDate)
  const dateMs = Number.isFinite(parsedDate) ? parsedDate : 0

  return buildWeightEntry({
    id: entry?.id || `weight-${dateMs}-${index}`,
    weightKg: weight,
    dateMs,
  })
}

function sortWeightsDesc(entries) {
  return [...entries].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  )
}

function createEmptyProfile(definition) {
  return {
    id: definition.id,
    name: definition.name,
    type: definition.type,
    activeFastStart: null,
    selectedGoal: GOALS[0].id,
    sessions: [],
    weights: [],
  }
}

function normalizeProfile(profile, definition) {
  const base = createEmptyProfile(definition)
  const activeFastSource =
    profile?.activeFastStart ??
    profile?.activeStart ??
    profile?.activeFast?.startAt ??
    profile?.activeFast?.startedAt
  const sessions = Array.isArray(profile?.sessions) ? profile.sessions : []
  const weights = Array.isArray(profile?.weights) ? profile.weights : []

  return {
    ...base,
    ...profile,
    id: definition.id,
    name: definition.name,
    type: definition.type,
    activeFastStart: normalizeActiveFastStart(activeFastSource),
    selectedGoal: normalizeGoalId(
      profile?.selectedGoal ?? profile?.selectedGoalId ?? profile?.goal,
    ),
    sessions: sortSessionsDesc(sessions.map(normalizeSession)),
    weights: sortWeightsDesc(weights.map(normalizeWeight).filter(Boolean)),
  }
}

function createDefaultAppData() {
  const profiles = Object.fromEntries(
    PROFILE_DEFS.map((definition) => [
      definition.id,
      createEmptyProfile(definition),
    ]),
  )

  return {
    version: 2,
    updatedAt: DEFAULT_UPDATED_AT,
    activeProfileId: 'real',
    profiles,
  }
}

function getProfilesObject(profiles) {
  if (Array.isArray(profiles)) {
    return Object.fromEntries(profiles.map((profile) => [profile.id, profile]))
  }

  return profiles && typeof profiles === 'object' ? profiles : {}
}

function migrateLegacyData() {
  const appData = createDefaultAppData()

  appData.profiles.real = normalizeProfile(
    {
      ...appData.profiles.real,
      activeFastStart: localStorage.getItem(LEGACY_STORAGE_KEYS.activeStart),
      selectedGoal: localStorage.getItem(LEGACY_STORAGE_KEYS.goal),
      sessions: readJson(LEGACY_STORAGE_KEYS.sessions, []),
      weights: readJson(LEGACY_STORAGE_KEYS.weights, []),
    },
    PROFILE_DEFS[0],
  )

  return appData
}

function normalizeAppData(savedData, fallbackUpdatedAt = DEFAULT_UPDATED_AT) {
  const rawProfiles = getProfilesObject(savedData.profiles)
  const profiles = Object.fromEntries(
    PROFILE_DEFS.map((definition) => [
      definition.id,
      normalizeProfile(rawProfiles[definition.id], definition),
    ]),
  )
  const activeProfileId = profiles[savedData.activeProfileId]
    ? savedData.activeProfileId
    : 'real'

  return {
    version: 2,
    updatedAt: savedData.updatedAt || fallbackUpdatedAt,
    activeProfileId,
    profiles,
  }
}

function isValidCloudData(data) {
  return Boolean(data && typeof data === 'object' && data.profiles)
}

function touchAppData(data, updatedAt = getIsoNow()) {
  return {
    ...data,
    updatedAt,
  }
}

function loadAppData() {
  const savedData = readJson(APP_STORAGE_KEY, null)

  if (!savedData) return migrateLegacyData()

  return normalizeAppData(savedData)
}

function getSessionStatus(durationMs, goalHours) {
  const ratio = durationMs / (goalHours * HOUR)

  if (ratio >= 1) return 'Goal reached'
  if (ratio >= 0.85) return 'Almost there'
  return 'Short fast'
}

function getOverviewSummary(draft) {
  const startMs = Date.parse(draft.startLocal)
  const endMs = Date.parse(draft.endLocal)
  const goal = getGoal(draft.goalId)
  const durationMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) ? endMs - startMs : 0
  const isValid =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
  const safeDurationMs = Math.max(0, durationMs)
  const progress = Math.min(safeDurationMs / (goal.hours * HOUR), 1)

  return {
    startMs,
    endMs,
    goal,
    durationMs: safeDurationMs,
    isValid,
    progressPercent: Math.round(progress * 100),
    status: isValid ? getSessionStatus(safeDurationMs, goal.hours) : 'Invalid',
  }
}

function getWeightEditSummary(draft) {
  const weight = Number.parseFloat(String(draft.weightValue).replace(',', '.'))
  const dateMs = Date.parse(draft.dateLocal)
  const isValid = Number.isFinite(weight) && weight > 0 && Number.isFinite(dateMs)

  return {
    dateMs,
    isValid,
    weightKg: isValid ? Number(weight.toFixed(1)) : 0,
  }
}

function App() {
  const shouldReduceMotion = useReducedMotion()
  const [showSplash, setShowSplash] = useState(true)
  const [appData, setAppData] = useState(() => loadAppData())
  const appDataRef = useRef(appData)
  const [weightInput, setWeightInput] = useState('')
  const [timerMode, setTimerMode] = useState('elapsed')
  const [showAllWeights, setShowAllWeights] = useState(false)
  const [now, setNow] = useState(null)
  const [overviewModal, setOverviewModal] = useState(null)
  const [activeStartModal, setActiveStartModal] = useState(null)
  const [weightModal, setWeightModal] = useState(null)
  const [authUser, setAuthUser] = useState(null)
  const [authReady, setAuthReady] = useState(!isSupabaseConfigured)
  const [hasCloudChecked, setHasCloudChecked] = useState(false)
  const [syncStatus, setSyncStatus] = useState(
    isSupabaseConfigured ? 'local' : 'unavailable',
  )
  const [syncMessage, setSyncMessage] = useState('')

  const activeProfile =
    appData.profiles[appData.activeProfileId] || appData.profiles.real
  const activeProfileId = activeProfile.id
  const isTestProfile = activeProfile.type === 'test'
  const activeStart = activeProfile.activeFastStart
  const selectedGoalId = activeProfile.selectedGoal
  const sessions = activeProfile.sessions
  const weights = activeProfile.weights
  const userEmail = authUser?.email || ''
  const userAvatar =
    authUser?.user_metadata?.avatar_url ||
    authUser?.user_metadata?.picture ||
    ''
  const isLoggedIn = Boolean(authUser)
  const authUserId = authUser?.id || ''
  const syncStatusLabel = {
    unavailable: 'Local only',
    local: 'Local only',
    syncing: 'Syncing',
    synced: 'Synced',
    error: 'Sync error',
  }[syncStatus]

  const selectedGoal = getGoal(selectedGoalId)
  const currentTime = now ?? activeStart ?? 0
  const elapsedMs = activeStart ? currentTime - activeStart : 0
  const goalMs = selectedGoal.hours * HOUR
  const progress = activeStart ? Math.min(elapsedMs / goalMs, 1) : 0
  const progressPercent = Math.round(progress * 100)
  const remainingMs = Math.max(0, goalMs - elapsedMs)
  const isGoalReached = Boolean(activeStart) && remainingMs === 0
  const timerLabel = activeStart
    ? timerMode === 'remaining'
      ? 'Time left'
      : 'Current fast'
    : 'Next fast'
  const timerDisplayMs =
    activeStart && timerMode === 'remaining' ? remainingMs : elapsedMs
  const targetMs = activeStart ? activeStart + goalMs : null
  const targetClock = targetMs ? formatClockTime(targetMs) : ''
  const targetIsTomorrow =
    activeStart && targetMs ? isNextDay(targetMs, currentTime) : false
  const timerDetail = activeStart
    ? isGoalReached
      ? `Goal reached · target was ${targetClock}`
      : targetIsTomorrow
        ? `Fast ends tomorrow at ${targetClock}`
        : `Fast ends at ${targetClock}`
    : `Next fast target: ${selectedGoal.hours}h`
  const latestWeight = weights[0]?.weightKg ?? null
  const visibleWeights = showAllWeights ? weights : weights.slice(0, 3)
  const overviewSummary = overviewModal
    ? getOverviewSummary(overviewModal)
    : null
  const weightEditSummary = weightModal
    ? getWeightEditSummary(weightModal)
    : null
  const activeStartDraftMs = activeStartModal
    ? Date.parse(activeStartModal.startLocal)
    : null
  const activeStartInvalid =
    activeStartModal &&
    (!Number.isFinite(activeStartDraftMs) || activeStartDraftMs > currentTime)
  const revealDelay = shouldReduceMotion ? 0 : 1.44
  const getRevealTransition = (delay = 0) => ({
    ...panelMotion.transition,
    delay: revealDelay + delay,
    duration: shouldReduceMotion ? 0.01 : panelMotion.transition.duration,
  })

  const stats = useMemo(() => {
    const totalMs = sessions.reduce(
      (sum, session) => sum + getSessionDurationMs(session),
      0,
    )
    const longestMs = sessions.reduce(
      (longest, session) => Math.max(longest, getSessionDurationMs(session)),
      0,
    )

    return {
      totalHours: formatHours(totalMs),
      sessionCount: sessions.length,
      longestFast: formatDuration(longestMs),
      latestWeight: latestWeight ? `${latestWeight} kg` : '--',
    }
  }, [latestWeight, sessions])

  const weightChartData = useMemo(
    () =>
      [...weights]
        .reverse()
        .map((entry) => ({
          name: formatChartDate(entry.createdAt),
          weight: Number(entry.weightKg),
        })),
    [weights],
  )

  const fastingChartData = useMemo(
    () =>
      [...sessions]
        .reverse()
        .map((session) => ({
          name: formatChartDate(session.endAt),
          hours: Number(formatHours(getSessionDurationMs(session))),
        })),
    [sessions],
  )

  const syncToCloud = useCallback(
    async (dataToSync = appDataRef.current) => {
      if (!isSupabaseConfigured || !supabase || !authUserId) {
        setSyncStatus(isSupabaseConfigured ? 'local' : 'unavailable')
        return false
      }

      setSyncStatus('syncing')
      setSyncMessage('')

      try {
        const { error } = await supabase.from(CLOUD_TABLE).upsert(
          {
            user_id: authUserId,
            data: dataToSync,
            updated_at: dataToSync.updatedAt || getIsoNow(),
          },
          { onConflict: 'user_id' },
        )

        if (error) throw error

        setSyncStatus('synced')
        return true
      } catch (error) {
        setSyncStatus('error')
        setSyncMessage(error.message || 'Cloud sync failed.')
        return false
      }
    },
    [authUserId],
  )

  useEffect(() => {
    appDataRef.current = appData
  }, [appData])

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return undefined

    let isMounted = true

    supabase.auth.getSession().then(({ data, error }) => {
      if (!isMounted) return

      if (error) {
        setSyncStatus('error')
        setSyncMessage(error.message)
      }

      setAuthUser(data.session?.user ?? null)
      setAuthReady(true)
    })

    const { data: listener } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        setAuthUser(session?.user ?? null)
        setHasCloudChecked(false)
        setSyncStatus(session ? 'syncing' : 'local')
        setSyncMessage('')
      },
    )

    return () => {
      isMounted = false
      listener.subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !authReady || !authUserId) {
      return undefined
    }

    let isCancelled = false

    async function reconcileCloudData() {
      setSyncStatus('syncing')
      setSyncMessage('')

      try {
        const { data: row, error } = await supabase
          .from(CLOUD_TABLE)
          .select('data, updated_at')
          .eq('user_id', authUserId)
          .maybeSingle()

        if (error) throw error

        const localData = appDataRef.current
        const hasCloudData = isValidCloudData(row?.data)

        if (!hasCloudData) {
          if (!isCancelled) {
            setHasCloudChecked(true)
            await syncToCloud(localData)
          }
          return
        }

        const cloudData = normalizeAppData(row.data, row.updated_at)
        const cloudTimestamp = Math.max(
          getTimestampMs(cloudData.updatedAt),
          getTimestampMs(row.updated_at),
        )
        const localTimestamp = getTimestampMs(localData.updatedAt)

        if (cloudTimestamp > localTimestamp) {
          if (isCancelled) return

          setAppData(cloudData)
          writeJson(APP_STORAGE_KEY, cloudData)
          setSyncStatus('synced')
        } else if (!isCancelled) {
          await syncToCloud(localData)
        }

        if (!isCancelled) setHasCloudChecked(true)
      } catch (error) {
        if (!isCancelled) {
          setSyncStatus('error')
          setSyncMessage(error.message || 'Cloud sync unavailable.')
          setHasCloudChecked(true)
        }
      }
    }

    reconcileCloudData()

    return () => {
      isCancelled = true
    }
  }, [authReady, authUserId, syncToCloud])

  useEffect(() => {
    if (
      !isSupabaseConfigured ||
      !authUserId ||
      !hasCloudChecked
    ) {
      return undefined
    }

    const timeoutId = window.setTimeout(() => {
      setSyncStatus('syncing')
      syncToCloud(appDataRef.current)
    }, 1000)

    return () => window.clearTimeout(timeoutId)
  }, [appData, authUserId, hasCloudChecked, syncToCloud])

  useEffect(() => {
    const timeoutId = window.setTimeout(
      () => setShowSplash(false),
      shouldReduceMotion ? 550 : 1900,
    )

    return () => window.clearTimeout(timeoutId)
  }, [shouldReduceMotion])

  useEffect(() => {
    if (!activeStart) return undefined

    const updateNow = () => setNow(Date.now())
    const timeoutId = window.setTimeout(updateNow, 0)
    const intervalId = window.setInterval(updateNow, 1000)

    return () => {
      window.clearTimeout(timeoutId)
      window.clearInterval(intervalId)
    }
  }, [activeStart])

  useEffect(() => {
    if (!overviewModal && !activeStartModal && !weightModal) return undefined

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOverviewModal(null)
        setActiveStartModal(null)
        setWeightModal(null)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeStartModal, overviewModal, weightModal])

  useEffect(() => {
    writeJson(APP_STORAGE_KEY, appData)
  }, [appData])

  function updateProfile(profileId, updater) {
    setAppData((current) => {
      const profile = current.profiles[profileId]
      if (!profile) return current

      const nextProfile = updater(profile)

      return {
        ...touchAppData(current),
        profiles: {
          ...current.profiles,
          [profileId]: nextProfile,
        },
      }
    })
  }

  function updateActiveProfile(updater) {
    updateProfile(activeProfileId, updater)
  }

  function switchProfile(profileId) {
    setAppData((current) =>
      current.profiles[profileId]
        ? touchAppData({ ...current, activeProfileId: profileId })
        : current,
    )
    setWeightInput('')
    setOverviewModal(null)
    setActiveStartModal(null)
    setWeightModal(null)
    setShowAllWeights(false)
    setNow(null)
  }

  function resetTestData() {
    if (!confirm('Reset only the Test profile data? Real profile data stays untouched.')) {
      return
    }

    updateProfile('test', () => createEmptyProfile(PROFILE_DEFS[1]))
    setWeightInput('')
    setOverviewModal(null)
    setActiveStartModal(null)
    setWeightModal(null)
    setShowAllWeights(false)
    setNow(null)
  }

  async function continueWithGoogle() {
    if (!isSupabaseConfigured || !supabase) {
      setSyncStatus('unavailable')
      setSyncMessage('Cloud sync is unavailable because Supabase env vars are missing.')
      return
    }

    setSyncStatus('syncing')
    setSyncMessage('')

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    })

    if (error) {
      setSyncStatus('error')
      setSyncMessage(error.message)
    }
  }

  async function signOut() {
    if (!isSupabaseConfigured || !supabase) return

    const { error } = await supabase.auth.signOut()

    if (error) {
      setSyncStatus('error')
      setSyncMessage(error.message)
      return
    }

    setAuthUser(null)
    setHasCloudChecked(false)
    setSyncStatus('local')
    setSyncMessage('')
  }

  function syncNow() {
    syncToCloud(appDataRef.current)
  }

  function startFasting() {
    if (activeStart) return
    const start = Date.now()

    updateActiveProfile((profile) => ({
      ...profile,
      activeFastStart: start,
    }))
    setNow(start)
  }

  function stopFasting() {
    if (!activeStart) return

    setOverviewModal({
      mode: 'stop',
      profileId: activeProfileId,
      sessionId: null,
      startLocal: toDateTimeInputValue(activeStart),
      endLocal: toDateTimeInputValue(Date.now()),
      goalId: selectedGoal.id,
      note: '',
    })
  }

  function openEditSession(session) {
    const goal = goalFromSession(session)

    setOverviewModal({
      mode: 'edit',
      profileId: activeProfileId,
      sessionId: session.id,
      startLocal: toDateTimeInputValue(session.startAt),
      endLocal: toDateTimeInputValue(session.endAt),
      goalId: goal.id,
      note: session.note || '',
    })
  }

  function openActiveStartModal() {
    if (!activeStart) return

    setNow(Date.now())
    setActiveStartModal({
      profileId: activeProfileId,
      startLocal: toDateTimeInputValue(activeStart),
    })
  }

  function updateOverviewField(field, value) {
    setOverviewModal((current) =>
      current ? { ...current, [field]: value } : current,
    )
  }

  function saveOverviewSession() {
    if (!overviewModal || !overviewSummary?.isValid) return

    const savedSession = buildSession({
      id: overviewModal.mode === 'edit' ? overviewModal.sessionId : createId(),
      startMs: overviewSummary.startMs,
      endMs: overviewSummary.endMs,
      goal: overviewSummary.goal,
      note: overviewModal.note,
    })

    if (overviewModal.mode === 'edit') {
      updateProfile(overviewModal.profileId, (profile) => ({
        ...profile,
        sessions: sortSessionsDesc(
          profile.sessions.map((session) =>
            session.id === overviewModal.sessionId ? savedSession : session,
          ),
        ),
      }))
    } else {
      updateProfile(overviewModal.profileId, (profile) => ({
        ...profile,
        activeFastStart: null,
        sessions: sortSessionsDesc([savedSession, ...profile.sessions]),
      }))
      setNow(overviewSummary.endMs)
    }

    setOverviewModal(null)
  }

  function deleteEditedSession() {
    if (!overviewModal || overviewModal.mode !== 'edit') return
    if (!confirm('Delete this fasting session?')) return

    updateProfile(overviewModal.profileId, (profile) => ({
      ...profile,
      sessions: profile.sessions.filter(
        (session) => session.id !== overviewModal.sessionId,
      ),
    }))
    setOverviewModal(null)
  }

  function discardActiveFast() {
    if (!overviewModal || overviewModal.mode !== 'stop') return
    if (!confirm('Discard this active fast without saving it?')) return

    updateProfile(overviewModal.profileId, (profile) => ({
      ...profile,
      activeFastStart: null,
    }))
    setNow(null)
    setOverviewModal(null)
  }

  function saveActiveStart() {
    if (!activeStartModal || activeStartInvalid) return

    updateProfile(activeStartModal.profileId, (profile) => ({
      ...profile,
      activeFastStart: activeStartDraftMs,
    }))
    setNow(null)
    setActiveStartModal(null)
  }

  function saveWeight(event) {
    event.preventDefault()

    const weight = Number.parseFloat(weightInput.replace(',', '.'))
    if (!Number.isFinite(weight) || weight <= 0) return

    const entry = {
      id: createId(),
      weightKg: Number(weight.toFixed(1)),
      dateMs: Date.now(),
    }
    const savedEntry = buildWeightEntry(entry)

    updateActiveProfile((profile) => ({
      ...profile,
      weights: sortWeightsDesc([savedEntry, ...profile.weights]),
    }))
    setWeightInput('')
  }

  function openEditWeight(entry) {
    setWeightModal({
      profileId: activeProfileId,
      weightId: entry.id,
      weightValue: String(entry.weightKg),
      dateLocal: toDateTimeInputValue(entry.createdAt),
    })
  }

  function updateWeightField(field, value) {
    setWeightModal((current) =>
      current ? { ...current, [field]: value } : current,
    )
  }

  function saveWeightEdit() {
    if (!weightModal || !weightEditSummary?.isValid) return

    const savedEntry = buildWeightEntry({
      id: weightModal.weightId,
      weightKg: weightEditSummary.weightKg,
      dateMs: weightEditSummary.dateMs,
    })

    updateProfile(weightModal.profileId, (profile) => ({
      ...profile,
      weights: sortWeightsDesc(
        profile.weights.map((entry) =>
          entry.id === weightModal.weightId ? savedEntry : entry,
        ),
      ),
    }))
    setWeightModal(null)
  }

  function deleteWeightEntry(entryOrId, profileId = activeProfileId) {
    const weightId =
      typeof entryOrId === 'string' ? entryOrId : entryOrId?.id
    if (!weightId) return
    if (!confirm('Delete this weight entry?')) return

    updateProfile(profileId, (profile) => ({
      ...profile,
      weights: profile.weights.filter((entry) => entry.id !== weightId),
    }))
    setWeightModal((current) =>
      current?.weightId === weightId ? null : current,
    )
  }

  return (
    <main className="app-shell">
      <motion.div
        className="app-content"
        initial={shouldReduceMotion ? false : { opacity: 0, y: 18, filter: 'blur(12px)' }}
        animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
        transition={getRevealTransition(0.08)}
      >
        <motion.header className="topbar" {...panelMotion} transition={getRevealTransition(0)}>
          <div className="brand-lockup">
            <div className="brand-badge" aria-hidden="true">
              <img src="/icon-192.png" alt="" />
            </div>
            <div>
              <p className="eyebrow">Marius Ardelean</p>
              <h1>MA Fasting</h1>
            </div>
          </div>
          <div className={`status-pill ${activeStart ? 'is-live' : ''}`}>
            {isGoalReached ? 'Goal reached' : activeStart ? 'Fasting' : 'Ready'}
          </div>
        </motion.header>

        <motion.section
          className="profile-zone"
          {...panelMotion}
          transition={getRevealTransition(0.06)}
        >
          <div className="profile-switcher" aria-label="Profile switcher">
            {PROFILE_DEFS.map((profile) => (
              <motion.button
                key={profile.id}
                className={`profile-tab ${
                  activeProfileId === profile.id ? 'is-selected' : ''
                }`}
                type="button"
                onClick={() => switchProfile(profile.id)}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96 }}
              >
                {profile.name}
              </motion.button>
            ))}
          </div>
          {isTestProfile && <span className="test-mode-badge">TEST MODE</span>}
          {isTestProfile && (
            <button className="reset-test-button" type="button" onClick={resetTestData}>
              Reset test data
            </button>
          )}
        </motion.section>

        <motion.section
          className="glass-panel account-card"
          {...panelMotion}
          transition={getRevealTransition(0.09)}
        >
          <div className="account-main">
            {isLoggedIn ? (
              <>
                <div className="account-avatar" aria-hidden="true">
                  {userAvatar ? (
                    <img src={userAvatar} alt="" />
                  ) : (
                    <span>{userEmail.slice(0, 1).toUpperCase()}</span>
                  )}
                </div>
                <div className="account-copy">
                  <p className="section-kicker">Cloud sync</p>
                  <strong>{userEmail}</strong>
                  <span className={`sync-status is-${syncStatus}`}>
                    {syncStatusLabel}
                  </span>
                </div>
              </>
            ) : (
              <div className="account-copy">
                <p className="section-kicker">Cloud sync</p>
                <strong>
                  {isSupabaseConfigured ? 'Sign in with Google' : 'Local only'}
                </strong>
                <span>
                  {isSupabaseConfigured
                    ? 'Sign in to sync your progress across devices.'
                    : 'Cloud sync is unavailable until Supabase env vars are set.'}
                </span>
              </div>
            )}
          </div>

          <div className="account-actions">
            {isLoggedIn ? (
              <>
                <motion.button
                  className="sync-button"
                  type="button"
                  onClick={syncNow}
                  disabled={syncStatus === 'syncing'}
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.96 }}
                >
                  Sync now
                </motion.button>
                <button className="account-link" type="button" onClick={signOut}>
                  Sign out
                </button>
              </>
            ) : (
              <motion.button
                className="sync-button"
                type="button"
                onClick={continueWithGoogle}
                disabled={!isSupabaseConfigured || syncStatus === 'syncing'}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96 }}
              >
                Continue with Google
              </motion.button>
            )}
          </div>

          {syncMessage && <p className="sync-message">{syncMessage}</p>}
        </motion.section>

        <motion.section
          className="glass-panel timer-panel"
          {...panelMotion}
          transition={getRevealTransition(0.12)}
        >
          <div
            className="progress-ring"
            role="progressbar"
            aria-label="Fasting goal progress"
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={progressPercent}
            style={{ '--progress': `${progress * 360}deg` }}
          >
            <span
              className="progress-bead"
              style={{ '--bead-opacity': progress > 0 ? 1 : 0 }}
              aria-hidden="true"
            />
            <div className="progress-ring-content">
              <span>{progressPercent}%</span>
              <small>{selectedGoal.label}</small>
            </div>
          </div>

          <div className="timer-copy">
            <p className="section-kicker">{timerLabel}</p>
            <motion.button
              className="timer-button"
              type="button"
              aria-label={`Switch timer to ${
                timerMode === 'elapsed' ? 'time left' : 'elapsed time'
              }`}
              disabled={!activeStart}
              onClick={() =>
                setTimerMode((current) =>
                  current === 'elapsed' ? 'remaining' : 'elapsed',
                )
              }
              whileTap={{ scale: activeStart ? 0.985 : 1 }}
            >
              <span className="timer-readout">{formatTimer(timerDisplayMs)}</span>
            </motion.button>
            {activeStart && (
              <div
                className="timer-switch"
                role="group"
                aria-label="Timer display mode"
              >
                <button
                  className={timerMode === 'elapsed' ? 'is-selected' : ''}
                  type="button"
                  onClick={() => setTimerMode('elapsed')}
                >
                  Elapsed
                </button>
                <button
                  className={timerMode === 'remaining' ? 'is-selected' : ''}
                  type="button"
                  onClick={() => setTimerMode('remaining')}
                >
                  Left
                </button>
              </div>
            )}
            <div className="timer-meta-row">
              <p className="muted timer-detail">{timerDetail}</p>
              {activeStart && (
                <motion.button
                  className="text-action"
                  type="button"
                  onClick={openActiveStartModal}
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.96 }}
                >
                  Edit start
                </motion.button>
              )}
            </div>

            <div className={`action-row ${activeStart ? 'is-fasting' : ''}`}>
              {activeStart ? (
                <div className="active-fast-pill" role="status">
                  Fasting active
                </div>
              ) : (
                <motion.button
                  className="primary-action"
                  type="button"
                  onClick={startFasting}
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                >
                  <Play size={18} aria-hidden="true" />
                  Start fasting
                </motion.button>
              )}
              <motion.button
                className={`secondary-action stop-action ${
                  activeStart ? 'is-active' : ''
                }`}
                type="button"
                onClick={stopFasting}
                disabled={!activeStart}
                whileHover={{ scale: activeStart ? 1.02 : 1 }}
                whileTap={{ scale: activeStart ? 0.98 : 1 }}
              >
                <Square size={17} aria-hidden="true" />
                {activeStart ? 'Stop fasting' : 'Stop'}
              </motion.button>
            </div>
          </div>
        </motion.section>

        <motion.section
          className="glass-panel goal-panel"
          {...panelMotion}
          transition={getRevealTransition(0.18)}
        >
          <div className="section-heading">
            <p className="section-kicker">Goal</p>
            <h2>{selectedGoal.hours} hour target</h2>
          </div>
          <div className="goal-grid" aria-label="Fasting goals">
            {GOALS.map((goal) => (
              <motion.button
                key={goal.id}
                className={`goal-button ${
                  selectedGoalId === goal.id ? 'is-selected' : ''
                }`}
                type="button"
                onClick={() =>
                  updateActiveProfile((profile) => ({
                    ...profile,
                    selectedGoal: goal.id,
                  }))
                }
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96 }}
              >
                <strong>{goal.label}</strong>
                <span>{goal.hours}h</span>
              </motion.button>
            ))}
          </div>
          <div className="progress-track">
            <span style={{ width: `${progressPercent}%` }} />
          </div>
        </motion.section>

        <section className="stat-grid">
          <StatCard label="Total hours" value={stats.totalHours} delay={revealDelay + 0.22} />
          <StatCard label="Sessions" value={stats.sessionCount} delay={revealDelay + 0.26} />
          <StatCard label="Longest fast" value={stats.longestFast} delay={revealDelay + 0.3} />
          <StatCard label="Latest weight" value={stats.latestWeight} delay={revealDelay + 0.34} />
        </section>

        <section className="content-grid">
          <motion.div
            className="glass-panel weight-panel"
            {...panelMotion}
            transition={getRevealTransition(0.38)}
          >
            <div className="section-heading">
              <p className="section-kicker">Weight</p>
              <h2>{latestWeight ? `${latestWeight} kg` : 'No entry yet'}</h2>
            </div>
            <form className="weight-form" onSubmit={saveWeight}>
              <label htmlFor="weight-input">Current weight</label>
              <div className="input-row">
                <input
                  id="weight-input"
                  inputMode="decimal"
                  min="1"
                  step="0.1"
                  type="number"
                  placeholder="kg"
                  value={weightInput}
                  onChange={(event) => setWeightInput(event.target.value)}
                />
                <motion.button
                  className="icon-action"
                  type="submit"
                  aria-label="Save weight"
                  whileHover={{ scale: 1.04 }}
                  whileTap={{ scale: 0.96 }}
                >
                  <Plus size={20} aria-hidden="true" />
                </motion.button>
              </div>
            </form>
            <div className="history-list compact-list">
              {visibleWeights.map((entry) => (
                <div className="history-row weight-row" key={entry.id}>
                  <div>
                    <span>{formatDate(entry.createdAt)}</span>
                    <small>Weight entry</small>
                  </div>
                  <div className="session-actions">
                    <strong>{entry.weightKg} kg</strong>
                    <motion.button
                      className="row-icon-button"
                      type="button"
                      aria-label="Edit weight entry"
                      onClick={() => openEditWeight(entry)}
                      whileHover={{ y: -1 }}
                      whileTap={{ scale: 0.92 }}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </motion.button>
                    <motion.button
                      className="row-icon-button danger-icon-button"
                      type="button"
                      aria-label="Delete weight entry"
                      onClick={() => deleteWeightEntry(entry)}
                      whileHover={{ y: -1 }}
                      whileTap={{ scale: 0.92 }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </motion.button>
                  </div>
                </div>
              ))}
              {weights.length === 0 && (
                <p className="empty-state">No weight entries yet</p>
              )}
              {weights.length > 3 && (
                <motion.button
                  className="list-toggle"
                  type="button"
                  onClick={() => setShowAllWeights((current) => !current)}
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.96 }}
                >
                  {showAllWeights ? 'Show less' : 'Show all'}
                </motion.button>
              )}
            </div>
          </motion.div>

          <motion.div
            className="glass-panel history-panel"
            {...panelMotion}
            transition={getRevealTransition(0.44)}
          >
            <div className="section-heading">
              <p className="section-kicker">History</p>
              <h2>Completed fasts</h2>
            </div>
            <div className="history-list">
              {sessions.map((session) => (
                <div className="history-row session-row" key={session.id}>
                  <div>
                    <span>{formatDate(session.endAt)}</span>
                    <small>Goal {session.goalLabel}</small>
                    {session.note && (
                      <em className="session-note">{session.note}</em>
                    )}
                  </div>
                  <div className="session-actions">
                    <strong>{formatDuration(getSessionDurationMs(session))}</strong>
                    <motion.button
                      className="row-icon-button"
                      type="button"
                      aria-label="Edit session"
                      onClick={() => openEditSession(session)}
                      whileHover={{ y: -1 }}
                      whileTap={{ scale: 0.92 }}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </motion.button>
                  </div>
                </div>
              ))}
              {sessions.length === 0 && (
                <p className="empty-state">No completed sessions yet</p>
              )}
            </div>
          </motion.div>
        </section>

        <section className="chart-grid">
          <ChartPanel
            title="Weight trend"
            empty={!weightChartData.length}
            delay={revealDelay + 0.5}
          >
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={weightChartData}>
                <CartesianGrid stroke="rgba(255,255,255,0.024)" vertical={false} />
                <XAxis
                  axisLine={false}
                  dataKey="name"
                  stroke="rgba(236,242,255,0.42)"
                  tickLine={false}
                />
                <YAxis
                  axisLine={false}
                  stroke="rgba(236,242,255,0.42)"
                  tickLine={false}
                  width={34}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelStyle={tooltipLabelStyle}
                  formatter={(value) => [`${value} kg`, 'Weight']}
                />
                <Line
                  type="monotone"
                  dataKey="weight"
                  stroke="#62f4ff"
                  strokeLinecap="round"
                  strokeWidth={2.25}
                  dot={{ fill: '#020819', stroke: '#9b5cff', strokeWidth: 2, r: 3 }}
                  activeDot={{ fill: '#62f4ff', stroke: '#f7fbff', strokeWidth: 1, r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </ChartPanel>

          <ChartPanel
            title="Fasting duration"
            empty={!fastingChartData.length}
            delay={revealDelay + 0.56}
          >
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={fastingChartData}>
                <CartesianGrid stroke="rgba(255,255,255,0.024)" vertical={false} />
                <XAxis
                  axisLine={false}
                  dataKey="name"
                  stroke="rgba(236,242,255,0.42)"
                  tickLine={false}
                />
                <YAxis
                  axisLine={false}
                  stroke="rgba(236,242,255,0.42)"
                  tickLine={false}
                  width={34}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelStyle={tooltipLabelStyle}
                  formatter={(value) => [`${value} h`, 'Duration']}
                />
                <Bar dataKey="hours" fill="url(#fastingGradient)" radius={6}>
                  <defs>
                    <linearGradient id="fastingGradient" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor="#9b5cff" />
                      <stop offset="100%" stopColor="#62f4ff" />
                    </linearGradient>
                  </defs>
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </ChartPanel>
        </section>
      </motion.div>

      {overviewModal && overviewSummary && (
        <SessionOverviewModal
          draft={overviewModal}
          summary={overviewSummary}
          onClose={() => setOverviewModal(null)}
          onDelete={deleteEditedSession}
          onDiscard={discardActiveFast}
          onFieldChange={updateOverviewField}
          onSave={saveOverviewSession}
        />
      )}

      {activeStartModal && (
        <EditStartModal
          draft={activeStartModal}
          isInvalid={Boolean(activeStartInvalid)}
          onClose={() => setActiveStartModal(null)}
          onFieldChange={(value) =>
            setActiveStartModal((current) =>
              current ? { ...current, startLocal: value } : current,
            )
          }
          onSave={saveActiveStart}
        />
      )}

      {weightModal && weightEditSummary && (
        <WeightEntryModal
          draft={weightModal}
          summary={weightEditSummary}
          onClose={() => setWeightModal(null)}
          onDelete={() =>
            deleteWeightEntry(weightModal.weightId, weightModal.profileId)
          }
          onFieldChange={updateWeightField}
          onSave={saveWeightEdit}
        />
      )}

      <AnimatePresence>
        {showSplash && <SplashScreen reducedMotion={Boolean(shouldReduceMotion)} />}
      </AnimatePresence>
    </main>
  )
}

function SplashScreen({ reducedMotion }) {
  const badgeMotion = reducedMotion
    ? { opacity: 1, scale: 1, filter: 'blur(0px)' }
    : { opacity: 1, scale: 1, filter: 'blur(0px)' }

  return (
    <motion.div
      className="splash-screen"
      aria-label="MA Fasting loading"
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: reducedMotion ? 1 : 1.02, filter: 'blur(12px)' }}
      transition={{ duration: reducedMotion ? 0.12 : 0.45, ease: 'easeInOut' }}
    >
      <motion.div
        className="splash-aura"
        initial={false}
        animate={reducedMotion ? {} : { rotate: 8, scale: 1.05 }}
        transition={{ duration: 2, ease: 'easeInOut' }}
      />
      <motion.div
        className="splash-mark"
        initial={
          reducedMotion
            ? badgeMotion
            : { opacity: 0, scale: 0.86, filter: 'blur(18px)' }
        }
        animate={badgeMotion}
        transition={{ duration: reducedMotion ? 0.01 : 0.72, ease: 'easeOut' }}
      >
        <img src="/icon-512.png" alt="" />
      </motion.div>
      <motion.p
        className="splash-word"
        initial={reducedMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reducedMotion ? 0.01 : 0.55, delay: reducedMotion ? 0 : 0.34 }}
      >
        fasting
      </motion.p>
    </motion.div>
  )
}

function StatCard({ label, value, delay }) {
  return (
    <motion.article
      className="glass-panel stat-card"
      {...panelMotion}
      transition={{ ...panelMotion.transition, delay }}
      whileHover={{ y: -2 }}
    >
      <span>{label}</span>
      <strong>{value}</strong>
    </motion.article>
  )
}

function ChartPanel({ title, children, empty, delay }) {
  return (
    <motion.div
      className="glass-panel chart-panel"
      {...panelMotion}
      transition={{ ...panelMotion.transition, delay }}
    >
      <div className="section-heading">
        <p className="section-kicker">Chart</p>
        <h2>{title}</h2>
      </div>
      {empty ? <p className="empty-state chart-empty">No data yet</p> : children}
    </motion.div>
  )
}

function SessionOverviewModal({
  draft,
  summary,
  onClose,
  onDelete,
  onDiscard,
  onFieldChange,
  onSave,
}) {
  const isEditing = draft.mode === 'edit'

  return (
    <motion.div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <motion.section
        className="glass-panel modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="overview-title"
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.28, ease: 'easeOut' }}
      >
        <div className="modal-heading">
          <div>
            <p className="section-kicker">{isEditing ? 'Edit session' : 'Stop fasting'}</p>
            <h2 id="overview-title">Fasting overview</h2>
          </div>
          <span className={`modal-status ${summary.status === 'Goal reached' ? 'is-success' : ''}`}>
            {summary.status}
          </span>
        </div>

        <div className="modal-fields">
          <label>
            <span>Start date and time</span>
            <input
              type="datetime-local"
              step="1"
              value={draft.startLocal}
              onChange={(event) => onFieldChange('startLocal', event.target.value)}
            />
          </label>
          <label>
            <span>End date and time</span>
            <input
              type="datetime-local"
              step="1"
              value={draft.endLocal}
              onChange={(event) => onFieldChange('endLocal', event.target.value)}
            />
          </label>
          <label>
            <span>Selected goal</span>
            <select
              value={draft.goalId}
              onChange={(event) => onFieldChange('goalId', event.target.value)}
            >
              {GOALS.map((goal) => (
                <option key={goal.id} value={goal.id}>
                  {goal.label} ({goal.hours}h)
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Optional note</span>
            <textarea
              placeholder="How did this fast feel?"
              value={draft.note || ''}
              onChange={(event) => onFieldChange('note', event.target.value)}
            />
          </label>
        </div>

        <div className="overview-summary">
          <div>
            <span>Total duration</span>
            <strong>
              {summary.isValid ? formatDuration(summary.durationMs) : '--'}
            </strong>
          </div>
          <div>
            <span>Progress</span>
            <strong>{summary.progressPercent}%</strong>
          </div>
        </div>

        <div className="modal-progress">
          <span style={{ width: `${summary.progressPercent}%` }} />
        </div>

        {!summary.isValid && (
          <p className="validation-message">End time must be after start time.</p>
        )}

        <div className="modal-actions">
          <motion.button
            className="primary-action"
            type="button"
            onClick={onSave}
            disabled={!summary.isValid}
            whileTap={{ scale: summary.isValid ? 0.98 : 1 }}
          >
            Save session
          </motion.button>
          <button className="modal-cancel" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>

        <button
          className="danger-link"
          type="button"
          onClick={isEditing ? onDelete : onDiscard}
        >
          {isEditing ? 'Delete session' : 'Discard fast'}
        </button>
      </motion.section>
    </motion.div>
  )
}

function EditStartModal({ draft, isInvalid, onClose, onFieldChange, onSave }) {
  return (
    <motion.div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <motion.section
        className="glass-panel modal-card compact-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-start-title"
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.28, ease: 'easeOut' }}
      >
        <div className="modal-heading">
          <div>
            <p className="section-kicker">Active fast</p>
            <h2 id="edit-start-title">Edit start</h2>
          </div>
        </div>

        <div className="modal-fields">
          <label>
            <span>Start date and time</span>
            <input
              type="datetime-local"
              step="1"
              value={draft.startLocal}
              onChange={(event) => onFieldChange(event.target.value)}
            />
          </label>
        </div>

        {isInvalid && (
          <p className="validation-message">Start time cannot be after now.</p>
        )}

        <div className="modal-actions">
          <motion.button
            className="primary-action"
            type="button"
            onClick={onSave}
            disabled={isInvalid}
            whileTap={{ scale: isInvalid ? 1 : 0.98 }}
          >
            Save start
          </motion.button>
          <button className="modal-cancel" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </motion.section>
    </motion.div>
  )
}

function WeightEntryModal({
  draft,
  summary,
  onClose,
  onDelete,
  onFieldChange,
  onSave,
}) {
  return (
    <motion.div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <motion.section
        className="glass-panel modal-card compact-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-weight-title"
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.28, ease: 'easeOut' }}
      >
        <div className="modal-heading">
          <div>
            <p className="section-kicker">Weight entry</p>
            <h2 id="edit-weight-title">Edit weight</h2>
          </div>
        </div>

        <div className="modal-fields">
          <label>
            <span>Weight in kg</span>
            <input
              inputMode="decimal"
              min="1"
              step="0.1"
              type="number"
              value={draft.weightValue}
              onChange={(event) =>
                onFieldChange('weightValue', event.target.value)
              }
            />
          </label>
          <label>
            <span>Date and time</span>
            <input
              type="datetime-local"
              step="1"
              value={draft.dateLocal}
              onChange={(event) =>
                onFieldChange('dateLocal', event.target.value)
              }
            />
          </label>
        </div>

        {!summary.isValid && (
          <p className="validation-message">
            Enter a positive weight and a valid date/time.
          </p>
        )}

        <div className="modal-actions">
          <motion.button
            className="primary-action"
            type="button"
            onClick={onSave}
            disabled={!summary.isValid}
            whileTap={{ scale: summary.isValid ? 0.98 : 1 }}
          >
            Save weight
          </motion.button>
          <button className="modal-cancel" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>

        <button className="danger-link" type="button" onClick={onDelete}>
          Delete entry
        </button>
      </motion.section>
    </motion.div>
  )
}

const tooltipStyle = {
  background: 'rgba(7, 12, 28, 0.92)',
  border: '1px solid rgba(255, 255, 255, 0.16)',
  borderRadius: '8px',
  color: '#f8fbff',
}

const tooltipLabelStyle = {
  color: '#b9c8ff',
}

export default App
