'use client'

import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import Link from 'next/link'
import { AnimatePresence, MotionConfig, motion } from 'framer-motion'
import { Check, CheckCircle2, Menu, MessageCircle, Minus, Plus, X } from 'lucide-react'
import { LANDING as L, type Plan } from '@/components/landing/content'
import { SUPPORT_WHATSAPP_DISPLAY, supportWhatsAppLink } from '@/lib/contact'
import { landingDisplayFont, landingFont } from '@/components/landing/fonts'
import { trpc } from '@/lib/trpc/client'
import { friendlyError } from '@/lib/errors/friendlyError'

// Design notes (6 Dec 2026, after the frontend-design brief). Subject: a cashier for Indonesian motorbike workshops
// and small shops; reader: the owner, often on a phone from a WhatsApp link. The one loud element is the hero's
// service note coming out of a thermal printer, with a plate number, a mechanic and member stamps: the thing every
// workshop hands over the counter. Photos (7 Dec, the owner missed them) sit in the workshop day, one per hour, and in
// one wide street-workshop band. Everything else stays quiet: sentence case, no card kit, no entrance animation
// per section. Palette: ink #0E1A17, floor #EEF1EF (workshop concrete), Laku teal #0F5F56, deep teal #0B3B36 for
// the dark bands, oil amber #E9A23B as the only accent, muted #55605C. Type: Barlow Condensed headings, Barlow text,
// the app's mono on the receipt only. Scale 15 / 17 / 19 / 21 / 28 / 44 / 60 / 80.

const DISPLAY = 'font-[family-name:var(--font-landing-display)] font-bold tracking-[-0.005em]'
const H2 = `${DISPLAY} text-[44px] leading-[1.02] md:text-[60px]`
const BODY = 'text-[17px] leading-[1.6] md:text-[19px]'
const WRAP = 'mx-auto w-full max-w-[1200px] px-5 md:px-10'
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E9A23B] focus-visible:ring-offset-2'

type ButtonTone = 'primary' | 'quiet' | 'oil' | 'onDark'
function ButtonLink({
  href,
  children,
  tone = 'primary',
  external = false,
  className = '',
}: {
  href: string
  children: ReactNode
  tone?: ButtonTone
  external?: boolean
  className?: string
}) {
  const tones = {
    primary: 'bg-[#0F5F56] text-white hover:bg-[#0B3B36]',
    quiet: 'border border-[#0E1A17]/20 text-[#0E1A17] hover:border-[#0E1A17]/40 hover:bg-white',
    oil: 'bg-[#E9A23B] text-[#0E1A17] hover:bg-[#F2B55A]',
    onDark: 'border border-white/30 text-white hover:bg-white/10',
  }[tone]
  const cls = `inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-6 text-[16px] font-semibold transition-colors ${tones} ${FOCUS} ${className}`
  return external ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
      {children}
    </a>
  ) : (
    <Link href={href} className={cls}>
      {children}
    </Link>
  )
}

// ─── Header ────────────────────────────────────────────────────────────────────
function Header() {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  const links = [
    { href: '#fitur', label: L.nav.features },
    { href: '#cara-kerja', label: L.nav.how },
    { href: '#harga', label: L.nav.pricing },
    { href: '#faq', label: L.nav.faq },
  ]
  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 border-b backdrop-blur-[12px] transition-colors duration-300 ${
        scrolled || open ? 'border-[#0E1A17]/10 bg-[#EEF1EF]/95' : 'border-transparent bg-[#EEF1EF]/70'
      }`}
    >
      <div className={`${WRAP} flex h-[72px] items-center justify-between gap-6`}>
        <Link href="/" className={`flex items-center gap-2.5 rounded-md ${FOCUS}`}>
          <img src="/logo.svg" alt="" className="h-8 w-8" />
          <span className={`${DISPLAY} text-[28px] leading-none text-[#0E1A17]`}>Laku POS</span>
        </Link>
        <nav className="hidden items-center gap-8 lg:flex">
          {links.map((l) => (
            <a
              key={l.href}
              href={l.href}
              className={`rounded-md text-[15px] font-medium text-[#0E1A17] hover:text-[#0F5F56] ${FOCUS}`}
            >
              {l.label}
            </a>
          ))}
        </nav>
        <div className="hidden items-center gap-5 lg:flex">
          <Link
            href="/login"
            className={`rounded-md text-[15px] font-medium text-[#0E1A17] hover:text-[#0F5F56] ${FOCUS}`}
          >
            {L.nav.login}
          </Link>
          <ButtonLink href="/register" className="min-h-11 px-5 text-[15px]">
            {L.nav.start}
          </ButtonLink>
        </div>
        <button
          className={`flex h-11 w-11 items-center justify-center rounded-full text-[#0E1A17] lg:hidden ${FOCUS}`}
          onClick={() => setOpen(!open)}
          aria-label={open ? 'Tutup menu' : 'Buka menu'}
          aria-expanded={open}
        >
          {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
        </button>
      </div>
      <AnimatePresence>
        {open && (
          <motion.nav
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden lg:hidden"
          >
            <div className={`${WRAP} flex flex-col pb-6`}>
              {links.map((l) => (
                <a
                  key={l.href}
                  href={l.href}
                  onClick={() => setOpen(false)}
                  className="py-3 text-[17px] font-medium text-[#0E1A17]"
                >
                  {l.label}
                </a>
              ))}
              <div className="mt-4 flex items-center gap-5">
                <ButtonLink href="/register">{L.nav.start}</ButtonLink>
                <Link href="/login" className="text-[17px] font-medium text-[#0E1A17]">
                  {L.nav.login}
                </Link>
              </div>
            </div>
          </motion.nav>
        )}
      </AnimatePresence>
    </header>
  )
}

// ─── Hero: the service note ────────────────────────────────────────────────────
/** Torn bottom edge of thermal paper. */
const TORN_EDGE = (() => {
  const teeth = 22
  const points = ['0 0', '100% 0']
  for (let i = teeth; i >= 0; i--) {
    const x = (i / teeth) * 100
    points.push(`${x}% ${i % 2 === 0 ? '100%' : 'calc(100% - 8px)'}`)
  }
  return `polygon(${points.join(', ')})`
})()

function Row({ left, right, strong = false }: { left: string; right: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? 'font-semibold' : ''}`}>
      <span>{left}</span>
      <span className="tabular-nums">{right}</span>
    </div>
  )
}

const Rule = () => <div aria-hidden className="my-3 border-t border-dashed border-[#0E1A17]/35" />

function ServiceNote() {
  const r = L.receipt
  return (
    <figure aria-label={r.caption} className="mx-auto w-full max-w-[380px]">
      {/* The printer's mouth; the paper comes out of the slot once, when the page opens. */}
      <div className="relative z-10 h-14 rounded-[18px] bg-[#1C2724] shadow-[0_18px_40px_-18px_rgba(14,26,23,0.55)]">
        <span aria-hidden className="absolute inset-x-6 bottom-3 h-[5px] rounded-full bg-black/70" />
      </div>
      <div className="relative mx-auto -mt-[18px] w-[88%] overflow-hidden pb-6">
        <motion.div
          initial={{ y: '-101%' }}
          animate={{ y: 0 }}
          transition={{ duration: 1.9, delay: 0.35, ease: [0.25, 0.1, 0.2, 1] }}
          style={{ clipPath: TORN_EDGE }}
          className="bg-white px-5 pb-8 pt-7 font-mono text-[12.5px] leading-[1.55] text-[#1A1F1D] shadow-[0_1px_0_rgba(0,0,0,0.04)]"
        >
          <div className="text-center">
            <p className="font-semibold">{r.shop}</p>
            <p>{r.address}</p>
          </div>
          <Rule />
          <Row left={r.kind} right={r.number} strong />
          <p>{r.date}</p>
          <div className="mt-3 flex items-center justify-between gap-3">
            {/* Indonesian private plates have been black on white since 2022 */}
            <span
              className={`${DISPLAY} inline-block rounded-[4px] border-2 border-[#0E1A17] px-2 py-0.5 text-[18px] leading-none tracking-[0.04em] text-[#0E1A17]`}
            >
              {r.plate}
            </span>
            <span className="text-right">{r.mechanic}</span>
          </div>
          <p className="mt-1.5">{r.vehicle}</p>
          <Rule />
          {r.lines.map(([item, price]) => (
            <Row key={item} left={item} right={price} />
          ))}
          <Rule />
          <Row left={r.total[0]} right={r.total[1]} strong />
          {r.paid.map(([k, v]) => (
            <Row key={k} left={k} right={v} />
          ))}
          <Rule />
          <div className="flex items-center justify-between gap-3">
            <span>{r.stampLabel}</span>
            <span className="flex gap-1" aria-label={`${r.stamps} dari ${r.stampsOf}`}>
              {Array.from({ length: r.stampsOf }, (_, i) => (
                <span
                  key={i}
                  aria-hidden
                  className={`h-2.5 w-2.5 rounded-full border border-[#0F5F56] ${i < r.stamps ? 'bg-[#0F5F56]' : ''}`}
                />
              ))}
            </span>
          </div>
          <p className="mt-2">{r.next}</p>
          <p className="mt-4 text-center">{r.thanks}</p>
        </motion.div>
      </div>
      <figcaption className="text-center text-[14px] text-[#55605C]">{r.caption}</figcaption>
    </figure>
  )
}

function Hero() {
  return (
    <section
      className={`${WRAP} grid items-center gap-14 pb-20 pt-[120px] md:pb-28 md:pt-[150px] lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-20`}
    >
      <div>
        <h1 className={`${DISPLAY} max-w-[14ch] text-balance text-[56px] leading-[0.95] text-[#0E1A17] md:text-[84px]`}>
          {L.hero.title}
        </h1>
        <p className={`mt-6 max-w-[34rem] ${BODY} text-[#55605C]`}>{L.hero.body}</p>
        <div className="mt-9 flex flex-wrap items-center gap-3">
          <ButtonLink href="/register">{L.hero.primary}</ButtonLink>
          <ButtonLink
            href={supportWhatsAppLink('Halo, saya ingin tahu lebih lanjut tentang Laku POS.')}
            tone="quiet"
            external
          >
            <MessageCircle className="h-[18px] w-[18px]" /> {L.hero.secondary}
          </ButtonLink>
        </div>
        <p className="mt-5 text-[15px] text-[#55605C]">{L.hero.fine}</p>
      </div>
      <ServiceNote />
    </section>
  )
}

// ─── A street workshop, full width ─────────────────────────────────────────────
function WidePhoto() {
  return (
    <div className="h-[56vw] max-h-[640px] min-h-[240px] overflow-hidden">
      <img
        src={L.wideImage.src}
        alt={L.wideImage.alt}
        loading="lazy"
        decoding="async"
        className="h-full w-full object-cover object-[center_60%]"
      />
    </div>
  )
}

// ─── A day at the workshop ─────────────────────────────────────────────────────
function Day() {
  return (
    <section id="cara-kerja" className="scroll-mt-20 border-t border-[#0E1A17]/10 bg-white py-20 md:py-28">
      <div className={WRAP}>
        <h2 className={`${H2} max-w-[18ch] text-[#0E1A17]`}>{L.day.title}</h2>
        <ol className="relative mt-14 grid gap-10 md:mt-16 md:grid-cols-4 md:gap-8">
          {/* The day's line: down the side on phones, across from md up */}
          <span
            aria-hidden
            className="absolute bottom-2 left-[5px] top-2 w-px bg-[#0E1A17]/15 md:bottom-auto md:left-0 md:right-0 md:top-[5px] md:h-px md:w-auto"
          />
          {L.day.items.map((s) => (
            <li key={s.time} className="relative pl-8 md:pl-0 md:pt-9">
              <span
                aria-hidden
                className="absolute left-0 top-2 h-[11px] w-[11px] rounded-full border-2 border-white bg-[#0F5F56] ring-1 ring-[#0F5F56] md:top-0"
              />
              <p className={`${DISPLAY} text-[40px] leading-none text-[#0F5F56] tabular-nums`}>{s.time}</p>
              <div className="mt-5 aspect-[4/3] overflow-hidden rounded-[14px] bg-[#EEF1EF]">
                <img src={s.image} alt={s.alt} loading="lazy" decoding="async" className="h-full w-full object-cover" />
              </div>
              <h3 className="mt-3 text-[21px] font-semibold text-[#0E1A17]">{s.title}</h3>
              <p className="mt-2 text-[17px] leading-[1.6] text-[#55605C]">{s.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

// ─── What is in it ─────────────────────────────────────────────────────────────
function Features() {
  const f = L.features
  return (
    <section id="fitur" className={`${WRAP} scroll-mt-20 py-20 md:py-28`}>
      <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:gap-20">
        <h2 className={`${H2} max-w-[14ch] text-balance text-[#0E1A17]`}>{f.title}</h2>
        <dl className="grid gap-x-12 gap-y-9 sm:grid-cols-2">
          {f.items.map((item) => (
            <div key={item.title} className="border-t border-[#0E1A17]/15 pt-4">
              <dt className="text-[19px] font-semibold text-[#0E1A17]">{item.title}</dt>
              <dd className="mt-1.5 text-[17px] leading-[1.6] text-[#55605C]">{item.body}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="mt-16 grid gap-4 rounded-[20px] bg-white p-6 md:grid-cols-[auto_1fr] md:items-baseline md:gap-8 md:p-8">
        <p className="text-[15px] font-semibold text-[#0F5F56]">{f.devicesLabel}</p>
        <p className="text-[17px] leading-[1.6] text-[#0E1A17]">
          {f.devices.slice(0, -1).join(', ')}, dan {f.devices[f.devices.length - 1]}.{' '}
          <span className="text-[#55605C]">{f.otherBusinesses}</span>
        </p>
      </div>
    </section>
  )
}

// ─── For the owner ─────────────────────────────────────────────────────────────
function Owner() {
  return (
    <section className="overflow-hidden bg-[#0B3B36] text-white">
      <div className="mx-auto grid max-w-[1440px] items-center gap-12 py-20 pl-5 md:py-24 md:pl-10 lg:grid-cols-[400px_minmax(0,1fr)] lg:gap-16 xl:pl-[calc((min(100vw,1440px)_-_1200px)/2_+_40px)]">
        <div className="pr-5 lg:pr-0">
          <h2 className={`${H2} max-w-[14ch]`}>{L.owner.title}</h2>
          <p className={`mt-6 ${BODY} text-white/75`}>{L.owner.body}</p>
          <ButtonLink href="/register" tone="oil" className="mt-9">
            {L.owner.cta}
          </ButtonLink>
        </div>
        <div className="overflow-hidden rounded-l-[16px] border border-r-0 border-white/15 shadow-[0_30px_60px_-30px_rgba(0,0,0,0.6)]">
          <img
            src="/landing/dashboard.jpg"
            alt={L.owner.imageAlt}
            loading="lazy"
            decoding="async"
            className="block h-auto w-full min-w-[640px] object-cover object-left-top"
          />
        </div>
      </div>
    </section>
  )
}

// ─── Pricing and FAQ ───────────────────────────────────────────────────────────
function PlanCard({ plan }: { plan: Plan }) {
  const dark = plan.highlight
  const href = plan.href ?? supportWhatsAppLink(plan.waMessage)
  const external = !plan.href
  return (
    <article
      className={`flex h-full flex-col rounded-[20px] p-7 md:p-8 ${dark ? 'bg-[#0B3B36] text-white' : 'border border-[#0E1A17]/10 bg-white text-[#0E1A17]'}`}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className={`${DISPLAY} text-[28px] leading-none`}>{plan.name}</h3>
        {plan.tag && (
          <span
            className={`rounded-full px-2.5 py-1 text-[13px] font-semibold ${dark ? 'bg-[#E9A23B] text-[#0E1A17]' : 'bg-[#EEF1EF] text-[#0F5F56]'}`}
          >
            {plan.tag}
          </span>
        )}
      </div>
      <p className={`mt-2 text-[15px] ${dark ? 'text-white/70' : 'text-[#55605C]'}`}>{plan.note}</p>
      <p className="mt-7 flex items-baseline gap-1.5">
        <span className={`${DISPLAY} text-[44px] leading-none tabular-nums`}>{plan.price}</span>
        {plan.period && (
          <span className={`text-[15px] ${dark ? 'text-white/70' : 'text-[#55605C]'}`}>{plan.period}</span>
        )}
      </p>
      <ul className={`mt-7 flex-1 space-y-3 border-t pt-7 ${dark ? 'border-white/15' : 'border-[#0E1A17]/10'}`}>
        {plan.features.map((feature) => (
          <li key={feature} className="flex items-start gap-3 text-[16px] leading-snug">
            <Check
              className={`mt-0.5 h-[18px] w-[18px] shrink-0 stroke-[2.25] ${dark ? 'text-[#E9A23B]' : 'text-[#0F5F56]'}`}
            />
            {feature}
          </li>
        ))}
      </ul>
      <a
        href={href}
        target={external ? '_blank' : undefined}
        rel={external ? 'noopener noreferrer' : undefined}
        className={`mt-9 inline-flex min-h-12 w-full items-center justify-center rounded-full px-6 text-[16px] font-semibold transition-colors ${FOCUS} ${
          dark ? 'bg-[#E9A23B] text-[#0E1A17] hover:bg-[#F2B55A]' : 'bg-[#0F5F56] text-white hover:bg-[#0B3B36]'
        }`}
      >
        {plan.cta}
      </a>
    </article>
  )
}

function Pricing() {
  const [mode, setMode] = useState<'sub' | 'once'>('sub')
  const plans = mode === 'sub' ? L.pricing.sub : L.pricing.once
  return (
    <section id="harga" className="scroll-mt-20 border-t border-[#0E1A17]/10 py-20 md:py-28">
      <div className={WRAP}>
        <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className={`${H2} text-[#0E1A17]`}>{L.pricing.title}</h2>
            <p className={`mt-5 max-w-[34rem] ${BODY} text-[#55605C]`}>{L.pricing.body}</p>
          </div>
          <div className="inline-flex w-fit gap-1 rounded-full border border-[#0E1A17]/10 bg-white p-1" role="tablist">
            {(['sub', 'once'] as const).map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={mode === m}
                onClick={() => setMode(m)}
                className={`relative min-h-11 rounded-full px-5 text-[15px] font-semibold transition-colors ${FOCUS} ${mode === m ? 'text-white' : 'text-[#55605C] hover:text-[#0E1A17]'}`}
              >
                {mode === m && (
                  <motion.span
                    layoutId="plan-mode"
                    className="absolute inset-0 rounded-full bg-[#0F5F56]"
                    transition={{ duration: 0.25 }}
                  />
                )}
                <span className="relative">{m === 'sub' ? L.pricing.subscription : L.pricing.oneTime}</span>
              </button>
            ))}
          </div>
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={mode}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className={`mt-12 grid items-stretch gap-5 ${plans.length === 4 ? 'md:grid-cols-2 xl:grid-cols-4' : 'md:grid-cols-3'}`}
          >
            {plans.map((p) => (
              <PlanCard key={p.name} plan={p} />
            ))}
          </motion.div>
        </AnimatePresence>

        <div className="mt-10 flex flex-col items-start justify-between gap-5 border-t border-[#0E1A17]/10 pt-8 md:flex-row md:items-center">
          <p className={`${BODY} max-w-[42rem] text-[#0E1A17]`}>{L.pricing.footnote}</p>
          <ButtonLink href="#kontak" tone="quiet">
            {L.pricing.contact}
          </ButtonLink>
        </div>
      </div>
    </section>
  )
}

function Faq() {
  const [open, setOpen] = useState<number | null>(0)
  return (
    <section id="faq" className={`${WRAP} scroll-mt-20 py-20 md:py-28`}>
      <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:gap-20">
        <h2 className={`${H2} text-[#0E1A17]`}>{L.faq.title}</h2>
        <div className="border-t border-[#0E1A17]/20">
          {L.faq.items.map((item, i) => (
            <div key={item.q} className="border-b border-[#0E1A17]/20">
              <button
                className={`flex w-full items-center justify-between gap-6 rounded-md py-5 text-left ${FOCUS}`}
                onClick={() => setOpen(open === i ? null : i)}
                aria-expanded={open === i}
              >
                <span className="text-[19px] font-semibold text-[#0E1A17] md:text-[21px]">{item.q}</span>
                {open === i ? <Minus className="h-5 w-5 shrink-0" /> : <Plus className="h-5 w-5 shrink-0" />}
              </button>
              <AnimatePresence initial={false}>
                {open === i && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.25 }}
                    className="overflow-hidden"
                  >
                    <p className="max-w-[60ch] pb-6 pr-10 text-[17px] leading-[1.6] text-[#55605C]">{item.a}</p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

// ─── Contact: saved for the team (superadmin → Pesan Masuk) ────────────────────
const TOPIC_KEYS = ['general', 'workshop', 'shop', 'partner'] as const

function Contact() {
  const [tab, setTab] = useState(0)
  const [form, setForm] = useState({ name: '', phone: '', business: '', message: '', agree: false, website: '' })
  const [error, setError] = useState('')
  const send = trpc.contact.submit.useMutation()
  const field =
    'w-full border-0 border-b border-[#0E1A17]/40 bg-transparent pb-2 pt-1 text-[17px] text-[#0E1A17] outline-none placeholder:text-[#55605C] focus:border-[#0F5F56]'
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      await send.mutateAsync({
        topic: TOPIC_KEYS[tab],
        name: form.name,
        phone: form.phone || undefined,
        businessName: form.business || undefined,
        message: form.message,
        website: form.website || undefined,
      })
    } catch (err) {
      setError(friendlyError(err, L.contact.failed))
    }
  }
  return (
    <section id="kontak" className="scroll-mt-20 border-t border-[#0E1A17]/10 bg-white py-20 md:py-28">
      <div className={`${WRAP} grid gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:gap-20`}>
        <div>
          <h2 className={`${H2} max-w-[14ch] text-[#0E1A17]`}>{L.contact.title}</h2>
          <p className={`mt-6 max-w-[30rem] ${BODY} text-[#55605C]`}>{L.contact.body}</p>
          <a
            href={supportWhatsAppLink()}
            target="_blank"
            rel="noopener noreferrer"
            className={`mt-8 inline-flex items-center gap-3 rounded-md text-[17px] font-medium text-[#0F5F56] hover:underline ${FOCUS}`}
          >
            <MessageCircle className="h-5 w-5 stroke-[1.75]" /> {L.contact.whatsapp} {SUPPORT_WHATSAPP_DISPLAY}
          </a>
        </div>
        <div>
          <AnimatePresence mode="wait">
            {send.isSuccess ? (
              <motion.div
                key="sent"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="rounded-[20px] bg-[#EEF1EF] p-8 md:p-10"
              >
                <CheckCircle2 className="h-8 w-8 stroke-[1.75] text-[#0F5F56]" />
                <h3 className="mt-5 text-[21px] font-semibold text-[#0E1A17]">{L.contact.sentTitle}</h3>
                <p className="mt-2 text-[17px] leading-[1.6] text-[#55605C]">{L.contact.sentBody}</p>
                <div className="mt-8 flex flex-wrap items-center gap-5">
                  <ButtonLink
                    href={supportWhatsAppLink(
                      `Halo, saya ${form.name}. Saya baru mengirim pesan lewat website Laku POS.`,
                    )}
                    external
                  >
                    {L.contact.sentWhatsapp}
                  </ButtonLink>
                  <button
                    onClick={() => {
                      send.reset()
                      setForm({ name: '', phone: '', business: '', message: '', agree: false, website: '' })
                    }}
                    className={`rounded-md text-[16px] font-semibold text-[#0E1A17] hover:text-[#0F5F56] ${FOCUS}`}
                  >
                    {L.contact.sendAnother}
                  </button>
                </div>
              </motion.div>
            ) : (
              <motion.div key="form" exit={{ opacity: 0 }}>
                <div
                  className="inline-flex flex-wrap gap-1 rounded-full border border-[#0E1A17]/10 bg-[#EEF1EF] p-1"
                  role="tablist"
                  aria-label="Topik pesan"
                >
                  {L.contact.tabs.map((t, i) => (
                    <button
                      key={t}
                      type="button"
                      role="tab"
                      aria-selected={tab === i}
                      onClick={() => setTab(i)}
                      className={`relative min-h-10 rounded-full px-4 text-[15px] font-semibold transition-colors ${FOCUS} ${tab === i ? 'text-white' : 'text-[#55605C] hover:text-[#0E1A17]'}`}
                    >
                      {tab === i && (
                        <motion.span
                          layoutId="contact-tab"
                          className="absolute inset-0 rounded-full bg-[#0F5F56]"
                          transition={{ duration: 0.25 }}
                        />
                      )}
                      <span className="relative">{t}</span>
                    </button>
                  ))}
                </div>
                <form onSubmit={submit} className="mt-10 flex flex-col gap-9">
                  <input
                    required
                    maxLength={100}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder={L.contact.name}
                    aria-label={L.contact.name}
                    autoComplete="name"
                    className={field}
                  />
                  <input
                    maxLength={30}
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    placeholder={L.contact.phone}
                    aria-label={L.contact.phone}
                    inputMode="tel"
                    autoComplete="tel"
                    className={field}
                  />
                  <input
                    maxLength={120}
                    value={form.business}
                    onChange={(e) => setForm({ ...form, business: e.target.value })}
                    placeholder={L.contact.business}
                    aria-label={L.contact.business}
                    autoComplete="organization"
                    className={field}
                  />
                  <textarea
                    required
                    maxLength={2000}
                    rows={2}
                    value={form.message}
                    onChange={(e) => setForm({ ...form, message: e.target.value })}
                    placeholder={L.contact.message}
                    aria-label={L.contact.message}
                    className={`${field} resize-none`}
                  />
                  {/* Honeypot: off-screen for people, filled in by bots */}
                  <input
                    tabIndex={-1}
                    autoComplete="off"
                    aria-hidden
                    value={form.website}
                    onChange={(e) => setForm({ ...form, website: e.target.value })}
                    className="absolute left-[-9999px] h-0 w-0 opacity-0"
                    name="website"
                  />
                  <label className="flex items-center gap-3 text-[16px] text-[#0E1A17]">
                    <input
                      type="checkbox"
                      required
                      checked={form.agree}
                      onChange={(e) => setForm({ ...form, agree: e.target.checked })}
                      className="h-[18px] w-[18px]"
                    />
                    {L.contact.agree}
                  </label>
                  {error && (
                    <p role="alert" className="text-[16px] text-red-700">
                      {error}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={send.isPending}
                    className={`inline-flex min-h-12 w-fit items-center rounded-full bg-[#0F5F56] px-7 text-[16px] font-semibold text-white transition-colors hover:bg-[#0B3B36] disabled:opacity-60 ${FOCUS}`}
                  >
                    {send.isPending ? L.contact.sending : L.contact.submit}
                  </button>
                </form>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </section>
  )
}

// ─── Footer ────────────────────────────────────────────────────────────────────
function Footer() {
  const cols: { title: string; links: { href: string; label: string; external?: boolean }[] }[] = [
    {
      title: L.footer.product,
      links: [
        { href: '#fitur', label: L.nav.features },
        { href: '#cara-kerja', label: L.nav.how },
        { href: '#harga', label: L.nav.pricing },
        { href: '#faq', label: L.nav.faq },
      ],
    },
    {
      title: L.footer.account,
      links: [
        { href: '/login', label: L.nav.login },
        { href: '/register', label: 'Daftar gratis' },
      ],
    },
    {
      title: L.footer.company,
      links: [
        { href: '#kontak', label: L.nav.contact },
        { href: supportWhatsAppLink('Halo, saya butuh bantuan dengan Laku POS.'), label: 'WhatsApp', external: true },
      ],
    },
  ]
  return (
    <footer className="bg-[#0B3B36] text-white">
      <div className={`${WRAP} grid gap-12 py-16 md:grid-cols-[minmax(0,1fr)_auto] md:gap-20`}>
        <div>
          <Link href="/" className={`inline-flex items-center gap-2.5 rounded-md ${FOCUS}`}>
            <img src="/logo-light.svg" alt="" className="h-8 w-8" />
            <span className={`${DISPLAY} text-[28px] leading-none`}>Laku POS</span>
          </Link>
          <p className="mt-4 max-w-[28rem] text-[16px] leading-[1.6] text-white/70">{L.footer.tagline}</p>
        </div>
        <div className="grid grid-cols-2 gap-10 sm:grid-cols-3">
          {cols.map((c) => (
            <div key={c.title}>
              <p className="text-[15px] text-white/60">{c.title}</p>
              <ul className="mt-3 space-y-2.5">
                {c.links.map((l) => (
                  <li key={l.label}>
                    <a
                      href={l.href}
                      target={l.external ? '_blank' : undefined}
                      rel={l.external ? 'noopener noreferrer' : undefined}
                      className={`rounded-md text-[16px] font-medium text-white hover:text-[#E9A23B] ${FOCUS}`}
                    >
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <div className="border-t border-white/10">
        <p className={`${WRAP} py-6 text-[14px] text-white/60`}>
          &copy; {new Date().getFullYear()} Laku POS. {L.footer.rights}
        </p>
      </div>
    </footer>
  )
}

export default function LandingPage() {
  return (
    <MotionConfig reducedMotion="user">
      <div
        className={`${landingFont.className} ${landingDisplayFont.variable} min-h-screen bg-[#EEF1EF] text-[#0E1A17] antialiased`}
      >
        <Header />
        <main>
          <Hero />
          <WidePhoto />
          <Day />
          <Features />
          <Owner />
          <Pricing />
          <Faq />
          <Contact />
        </main>
        <Footer />
      </div>
    </MotionConfig>
  )
}
