'use client';

import { useEffect, useState, useRef } from 'react';
import { buildStoryCaption } from '@/lib/story-caption';

declare global { interface Window { Telegram: any; } }

type RegStatus = 'none' | 'pending' | 'awaiting_views' | 'views_pending' | 'approved' | 'rejected' | 'expired';

interface EventItem {
  id: string; title: string; description?: string|null; date?: string|null;
  location?: string|null; repostUrl?: string|null; imageUrl?: string|null;
  hasOfferMedia?: boolean; tgOfferMediaType?: string|null; offerMediaUrl?: string|null;
  price?: number|null; discountPrice?: number|null;
  isPaidRepost?: boolean; payoutMode?: string|null; repostRewardUsdt?: number|null;
  repostsNeeded?: number|null; repostsFilled?: number;
  campaignStatus?: string|null;
  viewsReminderHours?: number|null;
  viewsWindowMaxHours?: number|null;
  isFeatured?: boolean;
  registration: {
    status: string; createdAt: string; adminNote?: string|null; paidAmount?: number|null;
    proofAcceptedAt?: string|null; viewsSubmittedAt?: string|null;
    viewsDetected?: number|null; viewsFinal?: number|null;
  } | null;
}

interface WalletData {
  balance: number; balanceRub: number;
  totalEarned: number; totalPaid: number;
  history: Array<{ type: string; amount: number; amountRub: number; title?: string; status?: string; date: string }>;
}

interface MeData {
  user: { first_name?: string|null; username?: string|null };
  wallet?: { balance: number; totalEarned: number; totalPaid: number } | null;
  referral?: { code: string|null; count: number; earnings: number };
  events: EventItem[];
}

const formatDate = (d?: string|null) =>
  d ? new Date(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : null;

// Telegram-style rich text: **bold** __italic__ ~~strike~~ `code` [text](url)
function renderRichText(text: string) {
  const escaped = text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<em>$1</em>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\n/g, '<br/>');
  return <span className="rich-text" dangerouslySetInnerHTML={{ __html: escaped }} />;
}

const statusMeta: Record<RegStatus, { icon: string; label: string; color: string }> = {
  none:            { icon: '📸', label: 'Зарегистрироваться', color: 'var(--accent-gold)' },
  pending:         { icon: '⏳', label: 'На проверке',        color: 'var(--accent-warning)' },
  awaiting_views:  { icon: '👁', label: 'Ждём просмотры',     color: 'var(--accent-warning)' },
  views_pending:   { icon: '🔍', label: 'Проверка охвата',    color: 'var(--accent-warning)' },
  approved:        { icon: '✅', label: 'Одобрено',           color: 'var(--accent-success)' },
  rejected:        { icon: '❌', label: 'Отклонено',          color: 'var(--accent-error)' },
  expired:         { icon: '⌛', label: 'Окно закрыто',       color: 'var(--text-muted)' },
};

export default function App() {
  const [initData, setInitData] = useState('');
  const [meData, setMeData] = useState<MeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadSuccess, setUploadSuccess] = useState(false);
  const [storyUrl, setStoryUrl] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'events'|'profile'>('events');
  const [focusEventId, setFocusEventId] = useState<string | null>(null);
  const [walletData, setWalletData] = useState<WalletData|null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawMsg, setWithdrawMsg] = useState('');
  const [theme, setTheme] = useState<'light'|'dark'>('light');
  const [offerMsg, setOfferMsg] = useState('');
  const [offerBusy, setOfferBusy] = useState(false);
  /** Deep-link ?repost=<eventId> — показать экран с одной кнопкой shareToStory */
  const [repostFocusId, setRepostFocusId] = useState<string | null>(null);
  const [storyMsg, setStoryMsg] = useState('');

  // Apply theme + deep link for shareToStory
  useEffect(() => {
    const saved = localStorage.getItem('cs-theme') as 'light'|'dark'|null;
    const initial = saved || 'light';
    setTheme(initial);
    document.documentElement.setAttribute('data-theme', initial);

    try {
      const qs = new URLSearchParams(window.location.search);
      const fromQs = qs.get('repost');
      const startParam = window.Telegram?.WebApp?.initDataUnsafe?.start_param as string | undefined;
      const fromStart =
        startParam?.startsWith('repost_') ? startParam.slice('repost_'.length) : null;
      const id = fromQs || fromStart;
      if (id) {
        setRepostFocusId(id);
        setFocusEventId(id);
        setActiveTab('events');
      }
    } catch {
      /* ignore */
    }
  }, []);

  const absoluteOfferMediaUrl = (eventId: string) => {
    if (typeof window === 'undefined') return '';
    const origin = window.location.origin;
    return `${origin}/api/events/${eventId}/offer-media`;
  };

  const storyCaption = (ev: EventItem) => {
    const isPremium = !!window.Telegram?.WebApp?.initDataUnsafe?.user?.is_premium;
    return buildStoryCaption({
      description: ev.description,
      title: ev.title,
      isPremium,
    });
  };

  const shareToStory = (ev: EventItem) => {
    setStoryMsg('');
    const tg = window.Telegram?.WebApp;
    const supports =
      typeof tg?.shareToStory === 'function' &&
      (typeof tg.isVersionAtLeast !== 'function' || tg.isVersionAtLeast('7.8'));
    if (!supports) {
      setStoryMsg(
        'Ваш Telegram не поддерживает «Репост в сторис» (нужен клиент Bot API ≥ 7.8). Получите материал в чат с ботом и выложите вручную.',
      );
      return;
    }
    if (!ev.hasOfferMedia && !ev.imageUrl && !ev.offerMediaUrl) {
      setStoryMsg('Нет медиа для сторис. Получите материал в чат с ботом.');
      return;
    }
    const mediaUrl = absoluteOfferMediaUrl(ev.id);
    const params: { text: string; widget_link?: { url: string; name?: string } } = {
      text: storyCaption(ev),
    };
    if (ev.repostUrl && /(?:^https?:\/\/)?(?:t\.me|telegram\.me)\//i.test(ev.repostUrl)) {
      const url = ev.repostUrl.startsWith('http') ? ev.repostUrl : `https://${ev.repostUrl}`;
      params.widget_link = { url, name: 'Открыть' };
    }
    try {
      tg.shareToStory(mediaUrl, params);
    } catch (err) {
      console.error('shareToStory', err);
      setStoryMsg('Не удалось открыть сторис. Попробуйте получить материал в чат с ботом.');
    }
  };

  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('cs-theme', next);
  };

  useEffect(() => {
    let cancelled = false;
    const applyTg = () => {
      const tg = window.Telegram?.WebApp;
      if (!tg) return false;
      try {
        tg.expand?.();
        tg.ready?.();
      } catch {
        /* stub WebApp outside Telegram */
      }
      const data = tg.initData || '';
      if (data) setInitData(data);
      return Boolean(data);
    };
    if (applyTg()) return;
    const timers = [
      setTimeout(() => applyTg(), 300),
      setTimeout(() => applyTg(), 800),
      setTimeout(() => applyTg(), 1500),
      setTimeout(() => {
        if (!cancelled) setLoading(false);
      }, 2000),
    ];
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    if (!initData) return;
    // Не отменяем fetch при Strict Mode remount — иначе initData не меняется
    // и повторный эффект не стартует, экран зависает на «Загрузка...».
    fetch('/api/me', { headers: { 'x-telegram-init-data': initData } })
      .then((r) => r.json())
      .then((d) => {
        setMeData(d);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [initData]);

  const refreshMe = () => {
    if (!initData) return;
    fetch('/api/me', { headers: { 'x-telegram-init-data': initData } })
      .then((r) => r.json())
      .then((d) => {
        setMeData(d);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };

  const loadWallet = () => {
    if (!initData) return;
    setWalletLoading(true);
    fetch('/api/wallet/me', { headers: { 'x-telegram-init-data': initData } })
      .then(r => r.json())
      .then(d => { setWalletData(d); setWalletLoading(false); })
      .catch(() => setWalletLoading(false));
  };

  useEffect(() => { if (activeTab === 'profile' && initData) loadWallet(); }, [activeTab, initData]);

  const handleWithdraw = async () => {
    if (!walletData || walletData.balance <= 0) return;
    const amount = prompt(`Сколько USDT вывести? (доступно: ${walletData.balance})`);
    if (!amount || Number(amount) <= 0) return;
    setWithdrawing(true); setWithdrawMsg('');
    try {
      const res = await fetch('/api/wallet/withdraw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-telegram-init-data': initData },
        body: JSON.stringify({ amount: Number(amount) }),
      });
      const data = await res.json();
      if (data.success) {
        setWithdrawMsg(`✅ ${amount} USDT отправлено на ваш CryptoBot!`);
        loadWallet();
      } else {
        setWithdrawMsg(`❌ ${data.error || 'Ошибка вывода'}`);
      }
    } catch { setWithdrawMsg('❌ Ошибка сети'); }
    setWithdrawing(false);
  };

  const openUpload = (eventId: string) => {
    setActiveEventId(eventId); setSelectedImage(null);
    setUploadError(''); setUploadSuccess(false); setStoryUrl('');
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    setUploadError('');
    const reader = new FileReader();
    reader.onload = () => setSelectedImage(reader.result as string);
    reader.readAsDataURL(file);
  };

  const handleUpload = async (stage: 'proof' | 'views' = 'proof') => {
    if (!selectedImage || !activeEventId || !initData) return;
    const currentEvent = meData?.events.find(e => e.id === activeEventId);
    if (stage === 'proof' && currentEvent?.isPaidRepost && !storyUrl.trim()) {
      setUploadError('Для платного репоста ссылка на сторис обязательна');
      return;
    }
    setUploading(true); setUploadError('');
    try {
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData,
          eventId: activeEventId,
          proofBase64: selectedImage,
          storyUrl: stage === 'proof' ? (storyUrl || null) : undefined,
          stage,
        }),
      });
      const data = await res.json();
      if (!res.ok) { setUploadError(data.error || 'Ошибка при отправке'); }
      else {
        setUploadSuccess(true); setSelectedImage(null);
        setTimeout(() => { refreshMe(); setUploadSuccess(false); setActiveEventId(null); }, 1800);
      }
    } catch { setUploadError('Ошибка сети. Попробуй ещё раз.'); }
    finally { setUploading(false); }
  };

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 16 }}>
        <div style={{ width: 40, height: 40, border: '3px solid rgba(200,168,110,0.2)', borderTopColor: 'var(--accent-gold)', borderRadius: '50%' }} className="spin" />
        <div style={{ color: 'var(--text-muted)', fontSize: 15, fontWeight: 600 }}>Загрузка...</div>
      </div>
    );
  }

  const events = meData?.events || [];
  const user = meData?.user;
  const nowMs = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const currentEvents = events
    .filter(ev => !ev.date || nowMs - new Date(ev.date).getTime() < DAY)
    .sort((a, b) => (b.isFeatured ? 1 : 0) - (a.isFeatured ? 1 : 0));
  const archivedEvents = events
    .filter(ev => ev.date && nowMs - new Date(ev.date).getTime() >= DAY)
    .sort((a, b) => new Date(b.date!).getTime() - new Date(a.date!).getTime());

  const focusEv =
    currentEvents.find((e) => e.id === (focusEventId ?? currentEvents[0]?.id)) ?? currentEvents[0];

  if (events.length === 0) {
    return (
      <div style={{ minHeight: '100vh', padding: '20px 20px 40px', maxWidth: 520, margin: '0 auto', position: 'relative', zIndex: 1 }}>
        <div style={{ textAlign: 'center', paddingTop: 60 }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>✨</div>
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: '-0.02em', color: 'var(--accent-cream)' }}>Мероприятий пока нет</div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 8 }}>Следи за обновлениями!</div>
        </div>
      </div>
    );
  }

  const handlePayment = async (ev: EventItem, type: 'full' | 'discount') => {
    const priceValue = type === 'full' ? ev.price : ev.discountPrice;
    const tgUser = window.Telegram?.WebApp?.initDataUnsafe?.user;
    try {
      const res = await fetch('/api/payment/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-telegram-init-data': initData },
        body: JSON.stringify({
          eventId: ev.id,
          eventTitle: ev.title,
          price: priceValue,
          type,
          telegram_id: tgUser?.id?.toString() || '',
          user: { first_name: tgUser?.first_name || meData?.user?.first_name || '', username: tgUser?.username || meData?.user?.username || '' },
        }),
      });
      const data = await res.json();
      if (data.success) {
        // Мини-апп закрывается, бот уже отправил ссылку на оплату в чат
        window.Telegram?.WebApp?.close?.();
      } else {
        alert('Ошибка: ' + (data.error || 'неизвестная'));
      }
    } catch {
      alert('Ошибка при отправке заявки');
    }
  };

  const UploadForm = ({ eventId, stage = 'proof' }: { eventId: string; stage?: 'proof' | 'views' }) => {
    const inputRef = useRef<HTMLInputElement | null>(null);
    const isViews = stage === 'views';
    return (
      <div style={{ marginTop: 12, borderTop: '1px solid var(--border-subtle)', paddingTop: 14 }}>
        <input ref={el => { inputRef.current = el; }} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFileChange} />

        {!isViews && (
          <div style={{ marginBottom: 12 }}>
            <label className="cs-field-label">🔗 Ссылка на вашу сторис {meData?.events.find(e => e.id === eventId)?.isPaidRepost ? <span style={{ color:'var(--accent-error)' }}>(обязательно)</span> : '(необязательно)'}</label>
            <input value={storyUrl} onChange={e => setStoryUrl(e.target.value)} placeholder="https://t.me/..." className="warm-input" style={{ width: '100%', padding: '12px 14px' }} />
          </div>
        )}
        {isViews && (
          <div style={{ marginBottom: 12, fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            Пришлите скрин списка просмотров этой сториз (счётчик охвата). Без него выплата не начисляется.
          </div>
        )}

        {!selectedImage ? (
          <div className="upload-zone" onClick={() => inputRef.current?.click()} style={{ padding: '22px 20px', textAlign: 'center' }}>
            <div style={{ fontSize: 32, marginBottom: 8 }}>{isViews ? '👁' : '📸'}</div>
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4 }}>{isViews ? 'Загрузить скрин просмотров' : 'Загрузить скриншот репоста'}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Нажми, чтобы выбрать фото</div>
          </div>
        ) : (
          <div>
            <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 10, overflow: 'hidden', marginBottom: 10 }}>
              <img src={selectedImage} alt="Preview" style={{ width: '100%', maxHeight: 240, objectFit: 'contain', display: 'block', background: 'var(--bg-primary)' }} />
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => inputRef.current?.click()} style={{ flex: 1, padding: '10px', fontSize: 13, fontWeight: 600, background: 'transparent', border: '1px solid var(--border-subtle)', borderRadius: 10, color: 'var(--text-muted)', cursor: 'pointer' }}>Другой файл</button>
              <button onClick={() => handleUpload(stage)} disabled={uploading} className="warm-btn-primary" style={{ flex: 2, padding: '10px', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                {uploading ? <><span style={{ width: 14, height: 14, border: '2px solid rgba(0,0,0,0.3)', borderTopColor: '#000', borderRadius: '50%', display: 'inline-block' }} className="spin" />Отправляем...</> : uploadSuccess ? '✅ Отправлено!' : '✅ Отправить'}
              </button>
            </div>
          </div>
        )}

        {uploadError && <div style={{ marginTop: 10, padding: '10px 14px', background: 'rgba(199,92,92,0.1)', border: '1px solid rgba(199,92,92,0.3)', borderRadius: 8, fontSize: 13, color: 'var(--accent-error)' }}>❌ {uploadError}</div>}
        {uploadSuccess && <div style={{ marginTop: 10, padding: '10px 14px', background: 'rgba(143,188,106,0.1)', border: '1px solid rgba(143,188,106,0.3)', borderRadius: 8, fontSize: 13, color: 'var(--accent-success)' }}>✅ {isViews ? 'Скрин просмотров отправлен!' : 'Скриншот отправлен! Ожидайте проверки.'}</div>}

        <button onClick={() => { setActiveEventId(null); setSelectedImage(null); }} style={{ width: '100%', marginTop: 10, padding: '9px', fontSize: 12, background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>Отмена</button>
      </div>
    );
  };

  // Profile view
  const ProfileView = () => (
    <div className="animate-fade-in">
      <div style={{ textAlign:'center', marginBottom:24 }}>
        <div style={{ fontSize:40, marginBottom:8 }}>👤</div>
        <div style={{ fontSize:22, fontWeight:800, color:'var(--accent-cream)' }}>{user?.first_name || 'Пользователь'}</div>
        {user?.username && <div style={{ fontSize:15, color:'var(--text-muted)', fontWeight:600 }}>@{user.username}</div>}
      </div>

      {/* Balance card */}
      <div style={{ background:'linear-gradient(135deg, rgba(212,168,83,0.12), rgba(200,168,110,0.06))', border:'1.5px solid rgba(212,168,83,0.35)', borderRadius:16, padding:'20px 24px', marginBottom:20, textAlign:'center' }}>
        <div className="cs-field-label" style={{ marginBottom:8 }}>💰 Баланс</div>
        <div style={{ fontSize:32, fontWeight:800, color:'var(--accent-cream)', letterSpacing:'-0.02em' }}>
          {walletLoading ? '...' : `${walletData?.balance?.toFixed(2) || '0.00'} USDT`}
        </div>
        {walletData && walletData.balanceRub > 0 && (
          <div style={{ fontSize:13, color:'var(--text-muted)', marginTop:4 }}>≈ {walletData.balanceRub.toLocaleString()} ₽</div>
        )}
        <button onClick={handleWithdraw} disabled={withdrawing || !walletData || walletData.balance < 1.5}
          className="warm-btn-primary" style={{ marginTop:16, padding:'12px 32px', fontSize:14, opacity: (!walletData || walletData.balance < 1.5) ? 0.5 : 1 }}>
          {withdrawing ? 'Выводим...' : '🏧 Вывести на CryptoBot'}
        </button>
        {walletData && walletData.balance > 0 && walletData.balance < 1.5 && (
          <div style={{ marginTop:8, fontSize:11, color:'var(--text-muted)' }}>
            Минимум для вывода — 1.5 USDT. Накопите ещё {(1.5 - walletData.balance).toFixed(2)} USDT
          </div>
        )}
        {withdrawMsg && (
          <div style={{ marginTop:12, padding:'10px 14px', borderRadius:8, fontSize:12, background: withdrawMsg.startsWith('✅') ? 'rgba(143,188,106,0.1)' : 'rgba(199,92,92,0.1)', color: withdrawMsg.startsWith('✅') ? 'var(--accent-success)' : 'var(--accent-error)' }}>
            {withdrawMsg}
          </div>
        )}
      </div>

      {/* Stats */}
      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:20 }}>
        <div style={{ background:'var(--bg-card)', border:'1px solid var(--border-subtle)', borderRadius:12, padding:'14px 16px', textAlign:'center' }}>
          <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:4 }}>Заработано</div>
          <div style={{ fontSize:18, fontWeight:700, color:'var(--accent-success)' }}>{walletData?.totalEarned?.toFixed(2) || '0.00'}</div>
          <div style={{ fontSize:10, color:'var(--text-muted)' }}>USDT</div>
        </div>
        <div style={{ background:'var(--bg-card)', border:'1px solid var(--border-subtle)', borderRadius:12, padding:'14px 16px', textAlign:'center' }}>
          <div style={{ fontSize:11, color:'var(--text-muted)', marginBottom:4 }}>Выведено</div>
          <div style={{ fontSize:18, fontWeight:700, color:'var(--accent-gold)' }}>{walletData?.totalPaid?.toFixed(2) || '0.00'}</div>
          <div style={{ fontSize:10, color:'var(--text-muted)' }}>USDT</div>
        </div>
      </div>

      {/* Referral block */}
      {meData?.referral?.code && (
        <div style={{ background:'linear-gradient(135deg, rgba(100,140,200,0.10), rgba(140,180,220,0.06))', border:'1px solid rgba(100,140,200,0.25)', borderRadius:16, padding:'20px 24px', marginBottom:20 }}>
          <div style={{ fontSize:14, fontWeight:700, color:'var(--accent-cream)', marginBottom:10 }}>👥 Рефералы</div>
          <div style={{ fontSize:12, color:'var(--text-muted)', lineHeight:1.6, marginBottom:14 }}>
            Пригласи друзей — получай <b style={{ color:'var(--accent-gold)' }}>10%</b> от их заработка на репостах навсегда!
            <br/>+ <b style={{ color:'var(--accent-success)' }}>0.1 USDT</b> бонус за первый репост друга
          </div>
          <div style={{ background:'var(--bg-card)', border:'1px solid var(--border-subtle)', borderRadius:10, padding:'10px 14px', fontSize:12, color:'var(--accent-cream)', marginBottom:12, wordBreak:'break-all', fontFamily:'monospace' }}>
            t.me/check_storis_bot?start=ref_{meData.referral.code}
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button onClick={() => {
              navigator.clipboard.writeText(`https://t.me/check_storis_bot?start=ref_${meData.referral!.code}`);
              const btn = document.getElementById('ref-copy-btn');
              if (btn) { btn.textContent = '✅ Скопировано!'; setTimeout(() => btn.textContent = '📋 Копировать', 2000); }
            }} id="ref-copy-btn" className="warm-btn-primary" style={{ flex:1, padding:'10px', fontSize:13 }}>
              📋 Копировать
            </button>
            <button onClick={() => {
              const text = `Зарабатывай на репостах сторис! 💰\n\nПереходи по ссылке и начни зарабатывать:\nhttps://t.me/check_storis_bot?start=ref_${meData.referral!.code}`;
              const tg = window.Telegram?.WebApp;
              if (tg?.switchInlineQuery) {
                tg.switchInlineQuery(text, ['users']);
              } else {
                const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(`https://t.me/check_storis_bot?start=ref_${meData.referral!.code}`)}&text=${encodeURIComponent('Зарабатывай на репостах сторис! 💰')}`;
                window.open(shareUrl, '_blank');
              }
            }} style={{ flex:1, padding:'10px', fontSize:13, fontWeight:600, background:'transparent', border:'1px solid var(--border-subtle)', borderRadius:10, color:'var(--text-muted)', cursor:'pointer' }}>
              📤 Поделиться
            </button>
          </div>
          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginTop:14 }}>
            <div style={{ background:'var(--bg-card)', border:'1px solid var(--border-subtle)', borderRadius:10, padding:'10px 14px', textAlign:'center' }}>
              <div style={{ fontSize:20, fontWeight:800, color:'var(--accent-cream)' }}>{meData.referral.count}</div>
              <div style={{ fontSize:10, color:'var(--text-muted)' }}>Друзей</div>
            </div>
            <div style={{ background:'var(--bg-card)', border:'1px solid var(--border-subtle)', borderRadius:10, padding:'10px 14px', textAlign:'center' }}>
              <div style={{ fontSize:20, fontWeight:800, color:'var(--accent-success)' }}>{meData.referral.earnings.toFixed(2)}</div>
              <div style={{ fontSize:10, color:'var(--text-muted)' }}>USDT заработано</div>
            </div>
          </div>
        </div>
      )}

      {/* History */}
      <div style={{ fontSize:14, fontWeight:700, color:'var(--accent-cream)', marginBottom:12 }}>📋 История операций</div>
      {(!walletData?.history || walletData.history.length === 0) ? (
        <div style={{ padding:'20px', textAlign:'center', color:'var(--text-muted)', fontSize:13 }}>Операций пока нет</div>
      ) : (
        walletData.history.map((h, i) => (
          <div key={i} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'12px 16px', background:'var(--bg-card)', border:'1px solid var(--border-subtle)', borderRadius:10, marginBottom:8 }}>
            <div>
              <div style={{ fontSize:13, fontWeight:600, color: h.type === 'earn' ? 'var(--accent-success)' : 'var(--accent-gold)' }}>
                {h.type === 'earn' ? `✅ +${h.amount} USDT` : `🏧 -${h.amount} USDT`}
              </div>
              <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:2 }}>
                {h.type === 'earn' ? h.title : (h.status === 'completed' ? 'Вывод выполнен' : h.status === 'failed' ? 'Ошибка вывода' : 'В обработке')}
              </div>
            </div>
            <div style={{ fontSize:11, color:'var(--text-muted)' }}>{new Date(h.date).toLocaleDateString('ru-RU')}</div>
          </div>
        ))
      )}

      {/* CryptoBot hint */}
      <div style={{ marginTop:16, padding:'12px 16px', background:'rgba(212,168,83,0.06)', border:'1px solid rgba(212,168,83,0.15)', borderRadius:10, fontSize:12, color:'var(--text-muted)', textAlign:'center' }}>
        💡 Для вывода средств активируйте <a href="https://t.me/CryptoBot" target="_blank" rel="noopener" style={{ color:'var(--accent-gold)' }}>@CryptoBot</a> в Telegram
      </div>

      {/* Theme toggle */}
      <div onClick={toggleTheme} className="theme-toggle" style={{ marginTop:16 }}>
        <div className="theme-toggle-track">
          <div className={`theme-toggle-thumb ${theme === 'dark' ? 'dark' : ''}`} />
        </div>
        <div style={{ flex:1 }}>
          <div style={{ fontSize:14, fontWeight:600, color:'var(--text-primary)' }}>
            {theme === 'light' ? '☀️ Светлая тема' : '🌙 Тёмная тема'}
          </div>
          <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:2 }}>
            Нажмите для переключения
          </div>
        </div>
      </div>

    </div>
  );

  const renderEventCard = (ev: EventItem) => {
        const reg = ev.registration;
        const rawStatus = reg ? reg.status : 'none';
        const regStatus = (statusMeta[rawStatus as RegStatus] ? rawStatus : 'none') as RegStatus;
        const meta = statusMeta[regStatus];
        const isOpen = activeEventId === ev.id;
        const isPast = false;
        const isViewsMode = !!ev.isPaidRepost && ev.payoutMode === 'views';

        const canRepost =
          !!ev.repostUrl || !!ev.hasOfferMedia || !!ev.description || !!ev.offerMediaUrl;
        const stepRepostDone = canRepost && regStatus !== 'none';
        const stepUploadDone = ['pending', 'awaiting_views', 'views_pending', 'approved', 'expired'].includes(regStatus);
        const stepViewsDone = ['views_pending', 'approved'].includes(regStatus);
        const stepDone = regStatus === 'approved';
        const mediaUrl = ev.offerMediaUrl || ev.imageUrl || null;

        const requestOffer = async () => {
          if (!initData) return;
          if (ev.repostUrl) {
            window.open(ev.repostUrl, '_blank', 'noopener,noreferrer');
            return;
          }
          setOfferBusy(true); setOfferMsg('');
          try {
            const res = await fetch(`/api/events/${ev.id}/send-offer`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ initData }),
            });
            const data = await res.json();
            if (!res.ok) setOfferMsg(data.error || 'Не удалось отправить');
            else if (data.mode === 'link' && data.url) window.open(data.url, '_blank', 'noopener,noreferrer');
            else setOfferMsg(data.message || 'Отправили в чат с ботом');
          } catch {
            setOfferMsg('Ошибка сети');
          }
          setOfferBusy(false);
        };

        return (
          <div key={ev.id} className="cs-hero-card" style={{ padding: '18px 20px', marginBottom: 14, position: 'relative', overflow: 'hidden', opacity: isPast ? 0.7 : 1,
            borderColor: ev.isFeatured ? 'rgba(212,168,83,0.5)' : regStatus === 'approved' ? 'rgba(143,188,106,0.3)' : ['pending','awaiting_views','views_pending'].includes(regStatus) ? 'rgba(212,168,83,0.25)' : regStatus === 'rejected' ? 'rgba(199,92,92,0.2)' : undefined,
          }}>
            <div style={{ marginBottom: 14 }}>
              <p className="cs-section-label">Ваши шаги</p>
              <div className={`cs-step ${stepRepostDone || regStatus !== 'none' ? 'done' : ''}`}>
                <span className="cs-step-num">{stepRepostDone || regStatus !== 'none' ? '✓' : '1'}</span>
                <span><strong>Репост</strong> — {ev.repostUrl ? 'откройте публикацию' : 'получите материал и выложите в сторис'}</span>
              </div>
              <div className={`cs-step ${stepUploadDone ? 'done' : ''}`}>
                <span className="cs-step-num">{stepUploadDone ? '✓' : '2'}</span>
                <span><strong>Скрин репоста</strong> — {isViewsMode ? 'фиксация участия (без оплаты)' : 'приложите фото сторис'}</span>
              </div>
              {isViewsMode && (
                <div className={`cs-step ${stepViewsDone ? 'done' : ''}`}>
                  <span className="cs-step-num">{stepViewsDone ? '✓' : '3'}</span>
                  <span><strong>Скрин просмотров</strong> — по нему считается выплата</span>
                </div>
              )}
              <div className={`cs-step ${stepDone ? 'done' : 'pending-step'}`}>
                <span className="cs-step-num">{stepDone ? '✓' : isViewsMode ? '4' : '3'}</span>
                <span><strong>Ответ</strong> — {
                  regStatus === 'pending' ? 'на проверке'
                  : regStatus === 'awaiting_views' ? 'ждите окно для скрина просмотров'
                  : regStatus === 'views_pending' ? 'охват на проверке'
                  : regStatus === 'rejected' ? 'нужен новый скрин'
                  : regStatus === 'expired' ? 'окно закрыто — без выплаты'
                  : regStatus === 'approved' ? (isViewsMode ? 'выплата по охвату' : 'вы в списке')
                  : 'после проверки'
                }</span>
              </div>
            </div>
            {/* Featured badge */}
            {ev.isFeatured && (
              <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:10, padding:'6px 12px', background:'linear-gradient(135deg, rgba(212,168,83,0.15), rgba(212,168,83,0.05))', border:'1px solid rgba(212,168,83,0.3)', borderRadius:8 }}>
                <span style={{ fontSize:14 }}>⭐</span>
                <span style={{ fontSize:12, fontWeight:700, color:'var(--accent-gold)', letterSpacing:'0.03em' }}>РЕКОМЕНДУЕМ</span>
              </div>
            )}

            {/* Картинка / медиа оффера */}
            {mediaUrl && (
              <div style={{ marginBottom: 12 }}>
                {ev.tgOfferMediaType === 'video' && !ev.imageUrl ? (
                  <video
                    src={mediaUrl}
                    controls
                    playsInline
                    className="event-image"
                    style={{ width: '100%', borderRadius: 12, background: '#000' }}
                  />
                ) : (
                  <img src={mediaUrl} alt="" className="event-image" />
                )}
                <a
                  href={mediaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ display: 'inline-block', marginTop: 8, fontSize: 12, color: 'var(--accent-gold)', fontWeight: 600 }}
                >
                  ↗ Открыть / скачать медиа
                </a>
              </div>
            )}

            {/* Paid repost badge */}
            {ev.isPaidRepost && isViewsMode && (
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10, padding:'8px 12px', background:'linear-gradient(135deg, rgba(212,168,83,0.1), rgba(143,188,106,0.06))', border:'1px solid rgba(212,168,83,0.25)', borderRadius:10 }}>
                <span style={{ fontSize:16 }}>👁</span>
                <div>
                  <div style={{ fontSize:13, fontWeight:700, color:'var(--accent-warm)' }}>Оплата по охвату</div>
                  <div style={{ fontSize:11, color:'var(--text-muted)' }}>Без базовой выплаты — только по скрину просмотров</div>
                </div>
              </div>
            )}
            {ev.isPaidRepost && !isViewsMode && ev.repostRewardUsdt && ev.repostRewardUsdt > 0 && (
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10, padding:'8px 12px', background:'linear-gradient(135deg, rgba(212,168,83,0.1), rgba(143,188,106,0.06))', border:'1px solid rgba(212,168,83,0.25)', borderRadius:10 }}>
                <span style={{ fontSize:16 }}>💰</span>
                <div>
                  <div style={{ fontSize:13, fontWeight:700, color:'var(--accent-warm)' }}>{ev.repostRewardUsdt} USDT за репост</div>
                  {ev.repostsNeeded && ev.repostsNeeded > 0 && (
                    <div style={{ fontSize:11, color:'var(--text-muted)' }}>Осталось: {Math.max(0, (ev.repostsNeeded || 0) - (ev.repostsFilled || 0))} из {ev.repostsNeeded}</div>
                  )}
                </div>
              </div>
            )}
            {ev.isPaidRepost && !isViewsMode && (!ev.repostRewardUsdt || ev.repostRewardUsdt <= 0) && (
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10, padding:'8px 12px', background:'rgba(200,168,110,0.06)', border:'1px solid var(--border-subtle)', borderRadius:10 }}>
                <span style={{ fontSize:16 }}>📸</span>
                <div style={{ fontSize:13, fontWeight:600, color:'var(--text-muted)' }}>Бесплатный репост</div>
              </div>
            )}

            {/* Заголовок + статус */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 12 }}>
              <div style={{ fontWeight: 800, fontSize: 17, lineHeight: 1.25, flex: 1, color: 'var(--accent-cream)' }}>{ev.title}</div>
              <span className={`cs-status-badge is-${regStatus}`}>{meta.icon} {meta.label}</span>
            </div>

            {ev.description && <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.5 }}>{renderRichText(ev.description)}</div>}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
              {ev.date && <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>📅 {formatDate(ev.date)}</span>}
              {ev.location && <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>📍 {ev.location}</span>}
            </div>

            {regStatus === 'approved' && (
              <div className="approved-banner" style={{ padding: '12px 16px', textAlign: 'center', marginBottom: 10 }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: 'var(--accent-success)', letterSpacing: '0.04em' }}>
                  {isViewsMode ? '✅ ВЫПЛАТА ПО ОХВАТУ' : '✅ ТЫ В СПИСКЕ УЧАСТНИКОВ'}
                </div>
              </div>
            )}

            {regStatus === 'awaiting_views' && (
              <div style={{ padding:'12px 16px', background:'rgba(212,168,83,0.08)', border:'1px solid rgba(212,168,83,0.25)', borderRadius:10, marginBottom:10, fontSize:13, color:'var(--text-muted)', lineHeight:1.45 }}>
                Участие принято. Через ~{ev.viewsReminderHours ?? 18} ч бот напомнит прислать скрин просмотров. Окно примерно до {ev.viewsWindowMaxHours ?? 26} ч после первого скрина. Без второго скрина выплата = 0.
              </div>
            )}
            {regStatus === 'views_pending' && (
              <div style={{ padding:'12px 16px', background:'rgba(212,168,83,0.08)', border:'1px solid rgba(212,168,83,0.25)', borderRadius:10, marginBottom:10, fontSize:13, color:'var(--accent-warning)' }}>
                Скрин просмотров на проверке{reg?.viewsDetected != null ? ` (OCR: ${reg.viewsDetected})` : ''}
              </div>
            )}
            {regStatus === 'expired' && (
              <div className="cs-alert error" style={{ marginBottom: 12 }}>
                ⌛ Окно для скрина просмотров закрыто — выплата не начислена
              </div>
            )}

            {regStatus === 'rejected' && (
              <div className="cs-alert error" style={{ marginBottom: 12 }}>
                ❌ Скриншот не прошёл{reg?.adminNote ? `: ${reg.adminNote}` : ''}
              </div>
            )}

            {/* Кнопки оплаты — только для обычных мероприятий (не платный репост) */}
            {!ev.isPaidRepost && (ev.price || ev.discountPrice) && !isPast && (
              <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
                {ev.price && (
                  <button onClick={() => handlePayment(ev, 'full')} className="warm-btn-primary" style={{ flex: 1, padding: '13px 10px', fontSize: 14, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontWeight: 800, fontSize: 18 }}>{ev.price} ₽</span>
                    <span style={{ fontSize: 11, opacity: 0.8 }}>Оплатить</span>
                  </button>
                )}
                {ev.discountPrice && (
                  <button
                    onClick={() => regStatus === 'approved' ? handlePayment(ev, 'discount') : null}
                    disabled={regStatus !== 'approved'}
                    style={{
                      flex: 1, padding: '13px 10px', fontSize: 14, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
                      borderRadius: 12, border: '1px solid', cursor: regStatus === 'approved' ? 'pointer' : 'not-allowed',
                      background: regStatus === 'approved' ? 'linear-gradient(135deg, rgba(143,188,106,0.15), rgba(143,188,106,0.08))' : 'rgba(200,168,110,0.04)',
                      borderColor: regStatus === 'approved' ? 'rgba(143,188,106,0.4)' : 'rgba(200,168,110,0.12)',
                      color: regStatus === 'approved' ? 'var(--accent-success)' : 'var(--text-muted)',
                      opacity: regStatus === 'approved' ? 1 : 0.5,
                      fontWeight: 700,
                    }}
                  >
                    <span style={{ fontWeight: 800, fontSize: 18, textDecoration: regStatus !== 'approved' ? 'line-through' : 'none' }}>{ev.discountPrice} ₽</span>
                    <span style={{ fontSize: 11, opacity: 0.8 }}>{regStatus === 'approved' ? 'Оплатить со скидкой' : '🔒 Сделай репост'}</span>
                  </button>
                )}
              </div>
            )}

            {/* Для платных репостов — инфо о награде */}
            {ev.isPaidRepost && regStatus === 'approved' && reg?.paidAmount && (
              <div style={{ padding:'12px 16px', background:'rgba(143,188,106,0.08)', border:'1px solid rgba(143,188,106,0.25)', borderRadius:10, marginBottom:10, textAlign:'center' }}>
                <div style={{ fontSize:13, fontWeight:700, color:'var(--accent-success)' }}>💸 Начислено {reg.paidAmount} USDT</div>
                <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:4 }}>Средства на вашем балансе → вкладка «Кабинет»</div>
              </div>
            )}

            {canRepost && (regStatus === 'none' || regStatus === 'rejected') && !isPast && (
              <div style={{ marginBottom: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(ev.hasOfferMedia || ev.imageUrl || ev.offerMediaUrl) && (
                  <button
                    type="button"
                    onClick={() => shareToStory(ev)}
                    className="cs-btn-xl warm-btn-primary"
                    style={{ width: '100%' }}
                  >
                    📲 Сделать репост
                  </button>
                )}
                {ev.repostUrl ? (
                  <a href={ev.repostUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'block', textDecoration: 'none' }}>
                    <div className="warm-btn" style={{ padding: '11px 16px', textAlign: 'center', fontSize: 13 }}>🔗 Открыть публикацию для репоста</div>
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={offerBusy}
                    onClick={requestOffer}
                    className="warm-btn"
                    style={{ width: '100%', padding: '11px 16px', fontSize: 13, cursor: 'pointer', border: 'none' }}
                  >
                    {offerBusy ? 'Отправляем…' : '💬 Получить материал в чат с ботом'}
                  </button>
                )}
                {(storyMsg || offerMsg) && (
                  <div style={{ fontSize: 12, color: 'var(--accent-warning)', lineHeight: 1.4 }}>
                    {storyMsg || offerMsg}
                  </div>
                )}
              </div>
            )}

            {!isPast && (regStatus === 'none' || regStatus === 'rejected') && !isOpen && (
              <button type="button" onClick={() => openUpload(ev.id)} className="cs-btn-xl warm-btn-primary">
                📷 {regStatus === 'rejected' ? 'Приложить новый скрин' : 'Приложить скрин'}
              </button>
            )}

            {!isPast && regStatus === 'awaiting_views' && !isOpen && (
              <button type="button" onClick={() => openUpload(ev.id)} className="cs-btn-xl warm-btn-primary">
                👁 Прислать скрин просмотров
              </button>
            )}

            {isOpen && <UploadForm eventId={ev.id} stage={regStatus === 'awaiting_views' ? 'views' : 'proof'} />}
          </div>
        );
  };

  const repostEv = repostFocusId
    ? events.find((e) => e.id === repostFocusId) || null
    : null;

  return (
    <div className="cs-app-shell animate-fade-in">
      {activeTab === 'profile' ? (
        <ProfileView />
      ) : (
        <>
          {repostEv && (
            <div
              style={{
                marginBottom: 16,
                padding: '18px 16px',
                borderRadius: 14,
                border: '1.5px solid rgba(212,168,83,0.4)',
                background: 'linear-gradient(135deg, rgba(212,168,83,0.12), rgba(143,188,106,0.06))',
              }}
            >
              <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--accent-cream)', marginBottom: 6 }}>
                Репост в сторис
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.4 }}>
                {repostEv.title}
              </div>
              {(repostEv.offerMediaUrl || repostEv.imageUrl) && (
                <img
                  src={repostEv.offerMediaUrl || repostEv.imageUrl || ''}
                  alt=""
                  style={{ width: '100%', maxHeight: 220, objectFit: 'contain', borderRadius: 10, marginBottom: 12, background: 'var(--bg-primary)' }}
                />
              )}
              {(repostEv.hasOfferMedia || repostEv.imageUrl || repostEv.offerMediaUrl) && (
                <button
                  type="button"
                  className="cs-btn-xl warm-btn-primary"
                  style={{ width: '100%', marginBottom: 8 }}
                  onClick={() => shareToStory(repostEv)}
                >
                  📲 Сделать репост
                </button>
              )}
              <button
                type="button"
                disabled={offerBusy}
                className="warm-btn"
                style={{ width: '100%', padding: '11px 16px', fontSize: 13, border: 'none', cursor: 'pointer' }}
                onClick={async () => {
                  setOfferBusy(true);
                  setStoryMsg('');
                  try {
                    const res = await fetch(`/api/events/${repostEv.id}/send-offer`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ initData }),
                    });
                    const data = await res.json();
                    if (data.mode === 'link' && data.url) {
                      window.open(data.url, '_blank');
                      setStoryMsg('Открыли публикацию');
                    } else {
                      setStoryMsg(data.message || data.error || 'Готово');
                    }
                  } catch {
                    setStoryMsg('Ошибка сети');
                  }
                  setOfferBusy(false);
                }}
              >
                {offerBusy ? 'Отправляем…' : '💬 Получить материал в чат с ботом'}
              </button>
              {storyMsg && (
                <div style={{ marginTop: 8, fontSize: 12, color: 'var(--accent-warning)', lineHeight: 1.4 }}>{storyMsg}</div>
              )}
              <button
                type="button"
                onClick={() => setRepostFocusId(null)}
                style={{ marginTop: 10, width: '100%', background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: 12, cursor: 'pointer' }}
              >
                Показать всю карточку кампании ↓
              </button>
            </div>
          )}

          {user?.first_name && !repostFocusId && (
            <p style={{ fontSize: 15, color: 'var(--text-muted)', margin: '0 0 10px' }}>
              Привет, <b style={{ color: 'var(--accent-cream)' }}>{user.first_name}</b>
            </p>
          )}

          {currentEvents.length === 0 && archivedEvents.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '48px 0' }}>
              <div style={{ fontSize: 48, marginBottom: 12 }}>🎪</div>
              <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-muted)', margin: 0 }}>Мероприятий пока нет</p>
            </div>
          ) : (
            <>
              {currentEvents.length > 1 && (
                <div className="cs-event-chips">
                  {currentEvents.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      className={`cs-event-chip ${(focusEventId ?? currentEvents[0]?.id) === ev.id ? 'active' : ''}`}
                      onClick={() => setFocusEventId(ev.id)}
                    >
                      {ev.title}
                    </button>
                  ))}
                </div>
              )}

              {focusEv && (
                <>
                  <h2 style={{ fontSize: 24, fontWeight: 800, margin: '0 0 8px', lineHeight: 1.25, color: 'var(--accent-cream)' }}>{focusEv.title}</h2>
                  <p style={{ fontSize: 15, color: 'var(--text-muted)', margin: '0 0 16px', lineHeight: 1.4 }}>
                    {[formatDate(focusEv.date), focusEv.location, focusEv.isPaidRepost && focusEv.payoutMode === 'views' ? 'оплата по охвату' : (focusEv.isPaidRepost && focusEv.repostRewardUsdt ? `награда ${focusEv.repostRewardUsdt} USDT` : null)]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {renderEventCard(focusEv)}
                </>
              )}

              {archivedEvents.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <button
                    type="button"
                    onClick={() => setArchiveOpen(!archiveOpen)}
                    className="cs-btn-xl outline"
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                  >
                    <span>📦 Архив ({archivedEvents.length})</span>
                    <span>{archiveOpen ? '▲' : '▼'}</span>
                  </button>
                  {archiveOpen &&
                    archivedEvents.map((ev) => (
                      <div key={ev.id} style={{ marginTop: 12, opacity: 0.85 }}>
                        {renderEventCard(ev)}
                      </div>
                    ))}
                </div>
              )}
            </>
          )}

          {!initData && (
            <div style={{ marginTop: 16, padding: '12px 16px', background: 'rgba(212,168,83,0.08)', border: '1px solid rgba(212,168,83,0.3)', borderRadius: 10, fontSize: 12, color: 'var(--accent-warning)', textAlign: 'center' }}>
              ⚠️ Открой приложение через Telegram-бота
            </div>
          )}
        </>
      )}

      <nav className="cs-bottom-nav" aria-label="Разделы">
        <button type="button" className={activeTab === 'events' ? 'on' : 'off'} onClick={() => setActiveTab('events')}>
          Мероприятия
        </button>
        <button type="button" className={activeTab === 'profile' ? 'on' : 'off'} onClick={() => setActiveTab('profile')}>
          Профиль
          {(meData?.wallet?.balance ?? 0) > 0 ? ' · 💰' : ''}
        </button>
      </nav>
    </div>
  );
}
