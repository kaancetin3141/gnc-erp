'use client'

import { useState, useRef, useEffect } from 'react'
import { useAppStore } from '@/store/app-store'
import { apiPost } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Building2, Shield, Database, MapPin, Mail, Lock, Eye, EyeOff, LogIn, Sparkles, AlertTriangle, Zap, ChevronDown, UserPlus, User, Ticket, Check, Copy, KeyRound, MailCheck, ArrowLeft } from 'lucide-react'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { SECTOR_OPTIONS, SECTOR_VIEWS, SECTOR_META, type TenantSector } from '@/lib/tenant-sector'
import type { SessionUser } from '@/types'

// NOT: Program Admini (superadmin) demo listede YOK — e-posta/kullanıcı adı + şifre ile girilir.
// Program Admini girişi: admin (veya admin@gnccrm.app) — şifre ayrıca verilmiştir.

// Tek tıkla denenebilecek demo hesaplar (şifre: 1234) — tüm modüller
const DEMO_GROUPS: { label: string; accounts: { email: string; name: string; role: string; badge: string }[] }[] = [
  {
    label: 'CRM / ERP (Ana)',
    accounts: [
      { email: 'demo@anadolu.com', name: 'Demir Yıldız', role: 'Yönetici (Admin)', badge: 'emerald' },
      { email: 'ayse.kaya@anadolu.com', name: 'Ayşe Kaya', role: 'Satış Müdürü', badge: 'sky' },
      { email: 'zeynep.arslan@outlook.com', name: 'Zeynep Arslan', role: 'Satış Temsilcisi', badge: 'amber' },
    ],
  },
  {
    label: 'Diğer Modüller',
    accounts: [
      { email: 'admin@sikkafe.com', name: 'Şık Kafe', role: 'Kafe Yöneticisi', badge: 'orange' },
      { email: 'admin@anadolumarket.com', name: 'Anadolu Market', role: 'Market Yöneticisi', badge: 'lime' },
      { email: 'admin@sikkuaför.com', name: 'Şık Kuaför', role: 'Kuaför Yöneticisi', badge: 'rose' },
      { email: 'admin@parksitesi.com', name: 'Park Sitesi', role: 'Site Yöneticisi', badge: 'violet' },
    ],
  },
  {
    label: 'Berber / Kuaför Personeli (Usta)',
    accounts: [
      { email: 'ahmet@sikkuaför.com', name: 'Ahmet Usta', role: 'Usta Berber — kendi randevu/izin/hizmet', badge: 'teal' },
    ],
  },
]

const BADGE_STYLES: Record<string, string> = {
  emerald: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  sky: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400',
  amber: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400',
  teal: 'bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-400',
  orange: 'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-400',
  lime: 'bg-lime-100 text-lime-700 dark:bg-lime-500/15 dark:text-lime-400',
  rose: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400',
  violet: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-400',
}

// Sektör seçim kartının altındaki "açılacak modüller" önizlemesinde
// görünüm anahtarı → insan-okur etiket dönüşümü
const MODULE_LABELS: Record<string, string> = {
  dashboard: 'Genel Bakış',
  customers: 'Müşteriler',
  'leads-maps': 'Potansiyel',
  pipeline: 'Fırsatlar',
  tasks: 'Görevler',
  chat: 'Mesajlar',
  'whatsapp-hub': 'WhatsApp',
  support: 'Destek',
  reports: 'Raporlar',
  erp: 'Ürün & Stok',
  quotes: 'Teklifler',
  invoices: 'Faturalar',
  orders: 'Siparişler',
  production: 'Üretim',
  irsaliye: 'Belgeler',
  expenses: 'Giderler',
  cafe: 'Kafe',
  market: 'Market',
  site: 'Site',
  'resident-portal': 'Sakin Portalı',
  appointments: 'Randevular',
  hr: 'İK',
  social: 'Sosyal Medya',
  users: 'Kullanıcılar',
  settings: 'Ayarlar',
}

type AuthMode = 'login' | 'register'
type RegisterMode = 'new' | 'join'

export function LoginScreen() {
  const setSession = useAppStore((s) => s.setSession)
  const setMustChangePassword = useAppStore((s) => s.setMustChangePassword)

  // ── Genel durum ──
  const [authMode, setAuthMode] = useState<AuthMode>('login')
  const [error, setError] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)

  // ── Giriş ──
  const [email, setEmail] = useState('') // kullanıcı adı da kabul edilir (örn. "admin" → admin@gnccrm.app)
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [checkingSeed, setCheckingSeed] = useState(true)
  const [needsSeed, setNeedsSeed] = useState(false)
  const [seeding, setSeeding] = useState(false)
  const [demoLoading, setDemoLoading] = useState<string | null>(null)
  const [showDemoAccounts, setShowDemoAccounts] = useState(false)

  // ── Şifremi unuttum / sıfırlama diyalogları
  const [forgotOpen, setForgotOpen] = useState(false)
  const [forgotEmail, setForgotEmail] = useState('')
  const [forgotBusy, setForgotBusy] = useState(false)
  const [forgotMsg, setForgotMsg] = useState<string | null>(null)
  const [forgotErr, setForgotErr] = useState<string | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [resetToken, setResetToken] = useState('')
  const [newPw, setNewPw] = useState('')
  const [newPw2, setNewPw2] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetMsg, setResetMsg] = useState<string | null>(null)
  const [resetErr, setResetErr] = useState<string | null>(null)

  // E-postadaki bağlantı: /?reset=<jeton> → yeni şifre diyaloğu
  useEffect(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('reset')
      if (t && t.length >= 20) {
        setResetToken(t)
        setResetOpen(true)
      }
    } catch {
      // yoksay
    }
  }, [])

  async function handleForgot(e: React.FormEvent) {
    e.preventDefault()
    setForgotBusy(true)
    setForgotErr(null)
    setForgotMsg(null)
    try {
      const res = await apiPost<{ message?: string }>('/api/auth/forgot-password', {
        email: (forgotEmail || email).trim(),
      })
      setForgotMsg(res?.message || 'Talebiniz alındı. Kayıtlıysa e-posta birkaç dakika içinde gelir.')
    } catch {
      setForgotErr('İstek gönderilemedi. Lütfen birkaç dakika sonra tekrar deneyin.')
    } finally {
      setForgotBusy(false)
    }
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault()
    setResetErr(null)
    setResetMsg(null)
    if (newPw.length < 6) {
      setResetErr('Yeni şifre en az 6 karakter olmalı.')
      return
    }
    if (newPw !== newPw2) {
      setResetErr('Şifreler birbiriyle eşleşmiyor.')
      return
    }
    setResetBusy(true)
    try {
      const res = await apiPost<{ message?: string }>('/api/auth/reset-password', {
        token: resetToken,
        password: newPw,
      })
      setResetMsg(res?.message || 'Şifreniz güncellendi. Yeni şifrenizle giriş yapabilirsiniz.')
      setNewPw('')
      setNewPw2('')
      try {
        window.history.replaceState({}, '', window.location.pathname)
      } catch {
        // yoksay
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      setResetErr(msg || 'Bağlantı geçersiz ya da süresi dolmuş. Yeni bir istek oluşturun.')
    } finally {
      setResetBusy(false)
    }
  }

  // ── Kayıt ──
  const [regMode, setRegMode] = useState<RegisterMode>('new')
  const [regName, setRegName] = useState('')
  const [regEmail, setRegEmail] = useState('')
  const [regPassword, setRegPassword] = useState('')
  const [regCompany, setRegCompany] = useState('')
  const [regCode, setRegCode] = useState('')
  // İşletme türü — kurucu "Yeni Şirket Kur" adımında seçer (berber mi kafe mi).
  // Seçime göre tenant'a sektör yazılır ve modüller ona göre açılır.
  const [regSector, setRegSector] = useState<TenantSector>('crm')
  const [regLoading, setRegLoading] = useState(false)
  const [regSuccess, setRegSuccess] = useState<{ inviteCode: string; companyName: string } | null>(null)
  const [copied, setCopied] = useState(false)
  // Oturum açılmayı bekleyen kayıt yanıtı — kullanıcı davet kodunu gördükten
  // sonra "Uygulamaya Gir" ile oturum kurulur (kod fark edilmeden geçilmesin).
  const pendingSession = useRef<{ sessionId: string; user: SessionUser } | null>(null)

  useEffect(() => {
    checkSeed()
  }, [])

  async function checkSeed() {
    try {
      const res = await fetch('/api/auth')
      const data = await res.json()
      setNeedsSeed(!data?.seeded)
    } catch {
      // sessiz — login denemesi yine de yapılabilir
    } finally {
      setCheckingSeed(false)
    }
  }

  async function handleSeed() {
    try {
      setSeeding(true)
      setError(null)
      await apiPost('/api/seed')
      await checkSeed()
      setNeedsSeed(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Seed başarısız')
    } finally {
      setSeeding(false)
    }
  }

  async function doLogin(loginEmail: string, loginPassword: string) {
    const res = await apiPost<{ sessionId: string; user: SessionUser; mustChangePassword: boolean }>(
      '/api/auth',
      { email: loginEmail, password: loginPassword },
    )
    // Varsayılan şifre uyarısı store'a yazılır — AuthenticatedApp içinde
    // kalıcı bir şerit + otomatik açılan şifre diyaloğu olarak gösterilir.
    // (Eski yöntemdeki banner giriş ekranında render ediliyordu ama başarılı
    // girişte ekran anında değiştiği için ASLA görünmüyordu.)
    setMustChangePassword(!!res.mustChangePassword)
    setSession(res.user, res.sessionId)
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    if (!email.trim() || !password) return
    try {
      setLoading(true)
      setError(null)
      await doLogin(email.trim(), password)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Giriş başarısız')
      setLoading(false)
    }
  }

  async function handleDemoLogin(demoEmail: string) {
    try {
      setDemoLoading(demoEmail)
      setError(null)
      await doLogin(demoEmail, '1234')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Demo giriş başarısız')
      setDemoLoading(null)
    }
  }

  function resetRegisterForm() {
    setRegName('')
    setRegEmail('')
    setRegPassword('')
    setRegCompany('')
    setRegCode('')
    setRegSector('crm')
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault()
    if (regLoading) return
    setRegLoading(true)
    setError(null)
    try {
      const body =
        regMode === 'new'
          ? {
              mode: 'new',
              companyName: regCompany.trim(),
              sector: regSector,
              name: regName.trim(),
              email: regEmail.trim(),
              password: regPassword,
            }
          : {
              mode: 'join',
              inviteCode: regCode.trim(),
              name: regName.trim(),
              email: regEmail.trim(),
              password: regPassword,
            }
      const res = await apiPost<{ sessionId: string; user: SessionUser; inviteCode?: string | null }>(
        '/api/auth/register',
        body,
      )
      if (regMode === 'new' && res.inviteCode) {
        // Yeni şirket — davet kodunu göster, oturum "Uygulamaya Gir" ile açılır
        pendingSession.current = { sessionId: res.sessionId, user: res.user }
        setRegSuccess({ inviteCode: res.inviteCode, companyName: regCompany.trim() })
      } else {
        // Davet koduyla personel katılımı — doğrudan uygulamaya gir
        setSession(res.user, res.sessionId)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Kayıt başarısız')
    } finally {
      setRegLoading(false)
    }
  }

  function enterAppWithNewAccount() {
    const p = pendingSession.current
    if (!p) return
    setSession(p.user, p.sessionId)
    pendingSession.current = null
  }

  async function copyInviteCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // pano izni yoksa sessiz geç
    }
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-gradient-to-br from-slate-50 via-white to-slate-100 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950">
      {/* Sol marka paneli */}
      <div className="lg:w-1/2 lg:min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white p-8 lg:p-12 flex flex-col justify-between relative overflow-hidden">
        <div className="absolute inset-0 opacity-10" style={{
          backgroundImage: 'radial-gradient(circle at 20% 30%, white 1px, transparent 1px), radial-gradient(circle at 70% 60%, white 1px, transparent 1px)',
          backgroundSize: '40px 40px, 60px 60px',
        }} />
        <div className="relative z-10">
          <div className="flex items-center gap-3 mb-12">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-emerald-400 to-teal-500 flex items-center justify-center font-bold text-lg shadow-lg shadow-emerald-500/20">
              G
            </div>
            <div>
              <div className="text-xl font-bold tracking-tight">GNC CRM</div>
              <div className="text-xs text-slate-400">Satış Süperapp</div>
            </div>
          </div>

          <h1 className="text-3xl lg:text-4xl font-bold leading-tight mb-4">
            Satış ekibinizin<br />
            <span className="bg-gradient-to-r from-emerald-400 to-teal-300 bg-clip-text text-transparent">
              tek merkezi
            </span>
          </h1>
          <p className="text-slate-300 text-lg mb-10 max-w-md">
            Müşteri portföyü, harita tabanlı potansiyel müşteri madenciliği, pipeline ve raporlar — hepsi tek platformda.
          </p>

          <div className="space-y-3 max-w-md">
            {[
              { icon: Building2, text: 'Müşteri 360° — tüm iletişim tek sayfada' },
              { icon: MapPin, text: 'Harita tabanlı potansiyel müşteri bulma' },
              { icon: Shield, text: 'Rol bazlı yetki + güvenli oturum yönetimi' },
              { icon: Database, text: 'Pipeline, görevler, raporlar, dışa aktarma' },
            ].map((f, i) => (
              <div key={i} className="flex items-center gap-3 text-slate-200">
                <div className="w-9 h-9 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                  <f.icon className="w-4 h-4" />
                </div>
                <span className="text-sm">{f.text}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="relative z-10 text-xs text-slate-400 mt-8">
          © 2025 GNC CRM · KOBİ segmenti için üretilmiştir · KVKK uyumlu
        </div>
      </div>

      {/* Sağ form paneli */}
      <div className="lg:w-1/2 flex-1 flex items-center justify-center p-6 lg:p-12">
        <div className="w-full max-w-md">
          {/* Sekmeler: Giriş Yap / Kayıt Ol */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 mb-6" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'login'}
              onClick={() => { setAuthMode('login'); setError(null) }}
              className={`h-10 rounded-lg text-sm font-medium transition-all ${
                authMode === 'login'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <span className="flex items-center justify-center gap-2">
                <LogIn className="w-4 h-4" />
                Giriş Yap
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'register'}
              onClick={() => { setAuthMode('register'); setError(null); setRegSuccess(null) }}
              className={`h-10 rounded-lg text-sm font-medium transition-all ${
                authMode === 'register'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <span className="flex items-center justify-center gap-2">
                <UserPlus className="w-4 h-4" />
                Kayıt Ol
              </span>
            </button>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2 dark:bg-red-950/40 dark:border-red-900 dark:text-red-400">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              {error}
            </div>
          )}

          {authMode === 'login' ? (
            <>
              <div className="mb-8">
                <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-1">Giriş Yap</h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Hesabınıza e-posta ve şifrenizle giriş yapın.
                </p>
              </div>

              {needsSeed && !checkingSeed && (
                <Card className="p-6 mb-6 border-amber-200 bg-amber-50">
                  <div className="flex items-start gap-3">
                    <Sparkles className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <div className="font-medium text-amber-900 mb-1">Demo verisi henüz oluşturulmadı</div>
                      <p className="text-sm text-amber-700 mb-3">
                        2 şirket, 8 kullanıcı, 30 müşteri ve örnek verileri oluşturmak için aşağıdaki butona tıklayın.
                      </p>
                      <Button onClick={handleSeed} disabled={seeding} size="sm">
                        {seeding ? 'Oluşturuluyor...' : 'Demo Verisi Oluştur'}
                      </Button>
                    </div>
                  </div>
                </Card>
              )}

              {checkingSeed ? (
                <div className="space-y-3">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : (
                <form onSubmit={handleLogin} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="login-email" className="text-xs">E-posta veya kullanıcı adı</Label>
                    <div className="relative">
                      <Mail className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <Input
                        id="login-email"
                        type="text"
                        inputMode="email"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        autoComplete="username"
                        placeholder="admin veya ornek@gncinc.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="pl-9 h-11"
                        disabled={loading}
                        required
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="login-password" className="text-xs">Şifre</Label>
                    <div className="relative">
                      <Lock className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <Input
                        id="login-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        placeholder="••••••••"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="pl-9 pr-10 h-11"
                        disabled={loading}
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                        tabIndex={-1}
                        aria-label={showPassword ? 'Şifreyi gizle' : 'Şifreyi göster'}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="flex justify-end -mt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setForgotEmail(email.trim())
                        setForgotMsg(null)
                        setForgotErr(null)
                        setForgotOpen(true)
                      }}
                      className="text-[11px] font-medium text-emerald-600 hover:text-emerald-700 hover:underline dark:text-emerald-400"
                    >
                      Parolamı unuttum
                    </button>
                  </div>

                  <Button
                    type="submit"
                    disabled={loading || !email.trim() || !password || needsSeed}
                    className="w-full h-11 bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                        Giriş yapılıyor...
                      </span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <LogIn className="w-4 h-4" />
                        Giriş Yap
                      </span>
                    )}
                  </Button>

                  {/* Demo girişi — giriş yap butonunun altında */}
                  <div className="relative py-1">
                    <div className="absolute inset-0 flex items-center">
                      <span className="w-full border-t border-slate-200 dark:border-slate-700" />
                    </div>
                    <div className="relative flex justify-center">
                      <span className="bg-white dark:bg-slate-900 px-3 text-[11px] uppercase tracking-wider text-slate-400 dark:text-slate-500">
                        veya
                      </span>
                    </div>
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    disabled={loading || needsSeed || !!demoLoading}
                    onClick={() => handleDemoLogin(DEMO_GROUPS[0].accounts[0].email)}
                    className="w-full h-11 border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 dark:border-emerald-500/30 dark:hover:bg-emerald-500/10 dark:hover:text-emerald-400 text-emerald-700 dark:text-emerald-400"
                  >
                    {demoLoading === DEMO_GROUPS[0].accounts[0].email ? (
                      <span className="flex items-center gap-2">
                        <span className="w-4 h-4 border-2 border-emerald-300 border-t-emerald-600 rounded-full animate-spin" />
                        Demo olarak giriliyor...
                      </span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <Zap className="w-4 h-4" />
                        Demo Girişi — Yönetici olarak gir
                      </span>
                    )}
                  </Button>

                  {/* Program Admini girişi kaldırıldı (talep) — superadmin
                      hesabıyla e-posta + şifre ile giriş yapılabilir */}

                  <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40">
                    <button
                      type="button"
                      onClick={() => setShowDemoAccounts((v) => !v)}
                      className="w-full flex items-center justify-between px-3 py-2.5 text-left"
                      aria-expanded={showDemoAccounts}
                    >
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-medium text-slate-600 dark:text-slate-300">Demo hesapları</span>
                        {' '}— şifre hepsinde <code className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700 font-mono text-[10px]">1234</code>
                      </span>
                      <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${showDemoAccounts ? 'rotate-180' : ''}`} />
                    </button>
                    {showDemoAccounts && (
                      <div className="px-2 pb-2 space-y-2 max-h-72 overflow-y-auto custom-scroll">
                        {DEMO_GROUPS.map((group) => (
                          <div key={group.label}>
                            <div className="px-2 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                              {group.label}
                            </div>
                            <div className="space-y-0.5">
                              {group.accounts.map((acc) => (
                                <button
                                  key={acc.email}
                                  type="button"
                                  disabled={loading || needsSeed || !!demoLoading}
                                  onClick={() => handleDemoLogin(acc.email)}
                                  className="w-full flex items-center justify-between gap-2 px-2 py-2 rounded-md hover:bg-white dark:hover:bg-slate-700/50 transition-colors disabled:opacity-50 text-left"
                                >
                                  <span className="flex items-center gap-2 min-w-0">
                                    <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium ${BADGE_STYLES[acc.badge]}`}>
                                      {acc.role}
                                    </span>
                                    <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">{acc.name}</span>
                                  </span>
                                  {demoLoading === acc.email ? (
                                    <span className="w-3.5 h-3.5 shrink-0 border-2 border-slate-300 border-t-slate-600 rounded-full animate-spin" />
                                  ) : (
                                    <Zap className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                                  )}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="text-[11px] text-slate-400 dark:text-slate-500 text-center leading-relaxed">
                    Oturumunuz 30 gün boyunca güvenli şekilde saklanır.<br />
                    Şifrenizi unuttuysanız yöneticiniz sıfırlayabilir.
                  </div>
                </form>
              )}
            </>
          ) : regSuccess ? (
            /* ── Kayıt başarılı: yeni şirketin davet kodu gösterilir ── */
            <div>
              <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/60 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-emerald-950/40 dark:to-teal-950/30 p-6 mb-4">
                <div className="w-12 h-12 rounded-xl bg-emerald-600 text-white flex items-center justify-center mb-4 shadow-lg shadow-emerald-600/20">
                  <Check className="w-6 h-6" />
                </div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-1">
                  Şirketiniz hazır!
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 mb-5">
                  <span className="font-medium">{regSuccess.companyName}</span> kaydı oluşturuldu. Personeliniz aşağıdaki{' '}
                  <span className="font-medium">davet koduyla</span> kayıt olarak şirketinizin altında görünecek.
                </p>

                <div className="rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 p-4 mb-4">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mb-2">
                    Şirket Davet Kodu
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-mono text-2xl font-bold tracking-wider text-slate-900 dark:text-white select-all">
                      {regSuccess.inviteCode}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => copyInviteCode(regSuccess.inviteCode)}
                      className="shrink-0 border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 dark:border-emerald-800 dark:hover:bg-emerald-900/30 dark:hover:text-emerald-400"
                    >
                      {copied ? (
                        <><Check className="w-3.5 h-3.5" /> Kopyalandı</>
                      ) : (
                        <><Copy className="w-3.5 h-3.5" /> Kopyala</>
                      )}
                    </Button>
                  </div>
                </div>

                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Kodu WhatsApp / e-posta ile ekibinizle paylaşın. Personel giriş sayfasında{' '}
                  <span className="font-medium">Kayıt Ol → Davet Koduyla Katıl</span> seçeneğiyle bu kodu girerek
                  hesap açar. Kod daha sonra <span className="font-medium">Kullanıcılar</span> modülünden de görüntülenebilir.
                </p>
              </div>

              <Button
                type="button"
                onClick={enterAppWithNewAccount}
                className="w-full h-11 bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
              >
                <span className="flex items-center gap-2">
                  <LogIn className="w-4 h-4" />
                  Uygulamaya Gir
                </span>
              </Button>

              <button
                type="button"
                onClick={() => { setRegSuccess(null); resetRegisterForm() }}
                className="w-full mt-3 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                Başka bir şirket kaydet
              </button>
            </div>
          ) : (
            /* ── Kayıt formu ── */
            <>
              <div className="mb-6">
                <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-1">Kayıt Ol</h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Yeni şirketiniz için hesap kurun veya davet koduyla ekibinize katılın.
                </p>
              </div>

              {/* Kayıt tipi seçimi */}
              <div className="grid grid-cols-2 gap-3 mb-5" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={regMode === 'new'}
                  onClick={() => { setRegMode('new'); setError(null) }}
                  className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                    regMode === 'new'
                      ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                      : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <Building2 className={`w-5 h-5 mb-2 ${regMode === 'new' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`} />
                  <div className={`text-sm font-medium ${regMode === 'new' ? 'text-emerald-800 dark:text-emerald-300' : 'text-slate-700 dark:text-slate-200'}`}>
                    Yeni Şirket Kur
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Yönetici hesabı açar
                  </div>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={regMode === 'join'}
                  onClick={() => { setRegMode('join'); setError(null) }}
                  className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                    regMode === 'join'
                      ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                      : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <Ticket className={`w-5 h-5 mb-2 ${regMode === 'join' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`} />
                  <div className={`text-sm font-medium ${regMode === 'join' ? 'text-emerald-800 dark:text-emerald-300' : 'text-slate-700 dark:text-slate-200'}`}>
                    Davet Koduyla Katıl
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Personel hesabı açar
                  </div>
                </button>
              </div>

              <form onSubmit={handleRegister} className="space-y-4">
                {regMode === 'new' && (
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-company" className="text-xs">Şirket Adı</Label>
                    <div className="relative">
                      <Building2 className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <Input
                        id="reg-company"
                        type="text"
                        autoComplete="organization"
                        placeholder="Örn. Yılmaz Ticaret Ltd. Şti."
                        value={regCompany}
                        onChange={(e) => setRegCompany(e.target.value)}
                        className="pl-9 h-11"
                        disabled={regLoading}
                        required
                        minLength={2}
                      />
                    </div>
                  </div>
                )}

                {regMode === 'new' && (
                  <div className="space-y-2">
                    <Label className="text-xs">
                      İşletme Türü
                      <span className="text-rose-500 ml-0.5">*</span>
                    </Label>
                    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="İşletme türü seçimi">
                      {SECTOR_OPTIONS.map((opt) => {
                        const selected = regSector === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            disabled={regLoading}
                            onClick={() => setRegSector(opt.value)}
                            className={`p-3 rounded-xl border-2 text-left transition-all disabled:opacity-60 ${
                              selected
                                ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                                : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-lg leading-none">{opt.emoji}</span>
                              {selected && <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />}
                            </div>
                            <div className={`text-[13px] font-semibold mt-1.5 ${selected ? 'text-emerald-800 dark:text-emerald-300' : 'text-slate-700 dark:text-slate-200'}`}>
                              {opt.label}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                              {opt.description}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                    {/* Seçilen sektöre göre açılacak modüller — canlı önizleme */}
                    <div className="rounded-lg border border-emerald-100 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20 px-3 py-2.5">
                      <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mb-1.5">
                        {SECTOR_META[regSector].emoji} {SECTOR_OPTIONS.find((o) => o.value === regSector)?.label} olarak şu modüller açılacak:
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {SECTOR_VIEWS[regSector].map((v) => (
                          <span
                            key={v}
                            className="text-[10px] px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-emerald-100 dark:border-emerald-900/60 text-slate-600 dark:text-slate-300"
                          >
                            {MODULE_LABELS[v] ?? v}
                          </span>
                        ))}
                      </div>
                      <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-1.5">
                        Sonradan Ayarlar &gt; Şirket bölümünden değiştirebilirsiniz.
                      </p>
                    </div>
                  </div>
                )}

                {regMode === 'join' && (
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-code" className="text-xs">Şirket Davet Kodu</Label>
                    <div className="relative">
                      <Ticket className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <Input
                        id="reg-code"
                        type="text"
                        autoCapitalize="characters"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder="GNC-XXXXX"
                        value={regCode}
                        onChange={(e) => setRegCode(e.target.value)}
                        className="pl-9 h-11 font-mono uppercase tracking-wider"
                        disabled={regLoading}
                        required
                        minLength={4}
                      />
                    </div>
                    <p className="text-[11px] text-slate-400 dark:text-slate-500">
                      Kodu şirket yöneticinizden alın (Kullanıcılar modülünde yazar).
                    </p>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="reg-name" className="text-xs">Ad Soyad</Label>
                  <div className="relative">
                    <User className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="reg-name"
                      type="text"
                      autoComplete="name"
                      placeholder="Örn. Ayşe Yılmaz"
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      className="pl-9 h-11"
                      disabled={regLoading}
                      required
                      minLength={3}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="reg-email" className="text-xs">E-posta</Label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="reg-email"
                      type="email"
                      autoComplete="email"
                      placeholder="ornek@sirket.com"
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      className="pl-9 h-11"
                      disabled={regLoading}
                      required
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="reg-password" className="text-xs">Şifre</Label>
                  <div className="relative">
                    <Lock className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <Input
                      id="reg-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="En az 6 karakter"
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      className="pl-9 pr-10 h-11"
                      disabled={regLoading}
                      required
                      minLength={6}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                      tabIndex={-1}
                      aria-label={showPassword ? 'Şifreyi gizle' : 'Şifreyi göster'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <Button
                  type="submit"
                  disabled={
                    regLoading
                    || !regName.trim() || regName.trim().length < 3
                    || !regEmail.trim()
                    || regPassword.length < 6
                    || (regMode === 'new' ? regCompany.trim().length < 2 : regCode.trim().length < 4)
                  }
                  className="w-full h-11 bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                >
                  {regLoading ? (
                    <span className="flex items-center gap-2">
                      <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                      Kayıt oluşturuluyor...
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <UserPlus className="w-4 h-4" />
                      {regMode === 'new' ? 'Şirketi Kur ve Başla' : 'Ekibe Katıl'}
                    </span>
                  )}
                </Button>

                <div className="text-[11px] text-slate-400 dark:text-slate-500 text-center leading-relaxed">
                  {regMode === 'new'
                    ? 'Şirketinizi kurar, size yönetici hesabı açar ve personel davet kodu üretir.'
                    : 'Girdiğiniz kodun sahibi şirketin altında personel hesabı açar.'}
                  <br />
                  Kayıt olarak KVKK aydınlatma metnini kabul etmiş olursunuz.
                </div>
              </form>
            </>
          )}
        </div>
      </div>
      {/* ── Şifremi unuttum ── */}
      <Dialog
        open={forgotOpen}
        onOpenChange={(o) => {
          setForgotOpen(o)
          if (!o) {
            setForgotMsg(null)
            setForgotErr(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-600" />
              Parolamı unuttum
            </DialogTitle>
            <DialogDescription>
              Kayıtlı e-posta adresine 30 dakika geçerli, tek kullanımlık bir sıfırlama bağlantısı gönderilir.
            </DialogDescription>
          </DialogHeader>

          {forgotMsg ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
              <div className="flex items-start gap-2">
                <MailCheck className="w-4 h-4 mt-0.5 shrink-0" />
                <div>
                  <b>{forgotMsg}</b>
                  <div className="mt-1.5 text-[11px] leading-relaxed opacity-90">
                    E-posta gelmezse spam klasörünü kontrol edin. Yöneticiniz de kullanıcı listesinden şifrenizi
                    sıfırlayabilir.
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleForgot} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="forgot-email" className="text-xs">E-posta veya kullanıcı adı</Label>
                <div className="relative">
                  <Mail className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <Input
                    id="forgot-email"
                    type="text"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoComplete="username"
                    placeholder="ornek@gncinc.com"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    className="pl-9 h-11"
                    disabled={forgotBusy}
                    required
                  />
                </div>
              </div>
              {forgotErr && <p className="text-xs text-rose-600 dark:text-rose-400">{forgotErr}</p>}
              <Button
                type="submit"
                disabled={forgotBusy || !forgotEmail.trim()}
                className="w-full h-10 bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {forgotBusy ? 'Gönderiliyor…' : 'Sıfırlama bağlantısı gönder'}
              </Button>
            </form>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setForgotOpen(false)}>
              <ArrowLeft className="w-4 h-4 mr-1" /> Kapat
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── E-postadaki bağlantı: yeni şifre ── */}
      <Dialog
        open={resetOpen}
        onOpenChange={(o) => {
          setResetOpen(o)
          if (!o) {
            setResetErr(null)
            setResetMsg(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-600" />
              Yeni şifre belirle
            </DialogTitle>
            <DialogDescription>
              E-postadaki bağlantıyla geldiniz. Yeni şifreniz en az 6 karakter olmalı.
            </DialogDescription>
          </DialogHeader>

          {resetMsg ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
              <div className="flex items-start gap-2">
                <Check className="w-4 h-4 mt-0.5 shrink-0" />
                <b>{resetMsg}</b>
              </div>
            </div>
          ) : (
            <form onSubmit={handleReset} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="reset-pw" className="text-xs">Yeni şifre</Label>
                <Input
                  id="reset-pw"
                  type="password"
                  autoComplete="new-password"
                  placeholder="En az 6 karakter"
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  className="h-11"
                  disabled={resetBusy}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reset-pw2" className="text-xs">Yeni şifre (tekrar)</Label>
                <Input
                  id="reset-pw2"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Şifreyi tekrar yazın"
                  value={newPw2}
                  onChange={(e) => setNewPw2(e.target.value)}
                  className="h-11"
                  disabled={resetBusy}
                  required
                />
              </div>
              {resetErr && <p className="text-xs text-rose-600 dark:text-rose-400">{resetErr}</p>}
              <Button
                type="submit"
                disabled={resetBusy || !newPw || !newPw2}
                className="w-full h-10 bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {resetBusy ? 'Kaydediliyor…' : 'Şifremi güncelle'}
              </Button>
            </form>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setResetOpen(false)
                setResetMsg(null)
                setResetErr(null)
              }}
            >
              {resetMsg ? 'Girişe dön' : 'Kapat'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
