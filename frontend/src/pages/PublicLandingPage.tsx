import { useState } from 'react'
import BrandMark from '../components/brand/BrandMark'
import { BRAND } from '../brand.config'

interface PublicLandingPageProps {
  isAuthenticated?: boolean
  onOpenPortal: () => void
}

const INSTALL_CMD = 'npm install -g present-cli'

const DEMO_STEPS = [
  {
    window: '0–10s',
    title: 'Initialize a project brain',
    cmd: 'present init --project --yes',
    detail: 'Creates a validated local SSSS Markdown vault and registers project boundaries offline.',
  },
  {
    window: '10–25s',
    title: 'Save a project decision',
    cmd: 'prsnt remember decision "Use staging dataset for integration tests." --slug test-dataset --project',
    detail: 'Persists an immutable SSSS v2 decision node with SHA-256 provenance and timestamp.',
  },
  {
    window: '25–45s',
    title: 'Start a fresh session & recall',
    cmd: 'prsnt recall "which dataset for integration tests" --local',
    detail: 'Any new Claude Code, Codex, Gemini, or Antigravity session retrieves the exact decision with zero cloud dependency.',
  },
  {
    window: '45–60s',
    title: 'Correct in place & enforce isolation',
    cmd: 'prsnt edit test-dataset "Use sandbox-v2 dataset (replaces staging)." --project',
    detail: 'Updates the active rule immediately while keeping unrelated repositories completely isolated.',
  },
] as const

const CORE_CAPABILITIES = [
  {
    title: 'Portable SSSS Markdown VFS',
    body: 'Every fact, rule, preference, and decision lives in plain, schema-validated Markdown files you own. Derived vector and lexical indexes rebuild deterministically from the vault.',
  },
  {
    title: 'Compiled Task Capsules',
    body: 'Before an AI coding tool edits a repository, Present compiles the exact project rules, recent operational observations, and owned CLI capabilities for that task.',
  },
  {
    title: '19 MIT Core Plugins & Composable CLI',
    body: 'Ships offline with Auth, SSSS, Mesh, Project Manager, Plugin Manager, Code Quality, OpenWiki, Automations, Calendar-ready workflows, and Composable CLI verbs (`present` / `prsnt`).',
  },
] as const

export default function PublicLandingPage({ isAuthenticated = false, onOpenPortal }: PublicLandingPageProps) {
  const [copied, setCopied] = useState(false)

  function copyInstall() {
    try {
      void navigator.clipboard?.writeText(INSTALL_CMD)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div
      data-testid="public-landing-page"
      style={{
        minHeight: '100vh',
        background: '#09090b',
        color: '#f4f4f5',
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
        WebkitFontSmoothing: 'antialiased',
      }}
    >
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 20,
          background: 'rgba(9, 9, 11, 0.82)',
          backdropFilter: 'blur(24px)',
          WebkitBackdropFilter: 'blur(24px)',
          borderBottom: '1px solid #27272a',
        }}
      >
        <div
          style={{
            maxWidth: 1080,
            margin: '0 auto',
            padding: '14px 24px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <BrandMark variant="lockup" height={34} />
          <nav
            aria-label="Public navigation"
            style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}
          >
            <a href="#quickstart" style={{ color: '#a1a1aa', textDecoration: 'none', fontSize: 14, fontWeight: 500 }}>
              Quickstart
            </a>
            <a href="#architecture" style={{ color: '#a1a1aa', textDecoration: 'none', fontSize: 14, fontWeight: 500 }}>
              Architecture
            </a>
            <a
              href="https://github.com/gregiteen/present"
              target="_blank"
              rel="noreferrer"
              style={{ color: '#a1a1aa', textDecoration: 'none', fontSize: 14, fontWeight: 500 }}
            >
              GitHub
            </a>
            <button
              type="button"
              onClick={onOpenPortal}
              style={{
                minHeight: 40,
                padding: '0 16px',
                borderRadius: 10,
                border: '1px solid #f4f4f5',
                background: '#f4f4f5',
                color: '#09090b',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {isAuthenticated ? 'Open Workspace →' : 'Cloud Portal →'}
            </button>
          </nav>
        </div>
      </header>

      <main style={{ maxWidth: 1080, margin: '0 auto', padding: '72px 24px 96px' }}>
        <section style={{ maxWidth: 780 }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 12px',
              borderRadius: 999,
              border: '1px solid #27272a',
              background: 'rgba(255, 255, 255, 0.03)',
              color: '#a1a1aa',
              fontSize: 12.5,
              fontFamily: "'JetBrains Mono', ui-monospace, monospace",
              marginBottom: 24,
            }}
          >
            <span>MIT Open-Core</span>
            <span>·</span>
            <span>present-cli &amp; prsnt</span>
            <span>·</span>
            <span>SSSS v2</span>
          </div>

          <h1
            style={{
              fontSize: 'clamp(2.25rem, 5vw, 3.5rem)',
              fontWeight: 500,
              letterSpacing: '-0.035em',
              lineHeight: 1.08,
              margin: '0 0 20px',
              color: '#ffffff',
            }}
          >
            Your AI tools are always in the present.
          </h1>

          <p
            style={{
              fontSize: '1.125rem',
              lineHeight: 1.65,
              color: '#a1a1aa',
              margin: '0 0 32px',
              maxWidth: 680,
            }}
          >
            {BRAND.tagline} Stop re-explaining yesterday’s architecture at the start of every session. Save one
            validated SSSS decision, open any fresh coding harness, and pick up immediately with provenance.
          </p>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              marginBottom: 20,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 14,
                padding: '10px 14px 10px 18px',
                borderRadius: 12,
                border: '1px solid #27272a',
                background: '#111114',
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                fontSize: 14,
              }}
            >
              <span style={{ color: '#71717a', userSelect: 'none' }}>$</span>
              <code style={{ color: '#f4f4f5' }}>{INSTALL_CMD}</code>
              <button
                type="button"
                onClick={copyInstall}
                aria-label="Copy install command"
                style={{
                  minHeight: 32,
                  padding: '0 10px',
                  borderRadius: 7,
                  border: '1px solid #27272a',
                  background: 'rgba(255,255,255,0.04)',
                  color: '#d4d4d8',
                  fontSize: 12,
                  fontFamily: "'Inter', sans-serif",
                  cursor: 'pointer',
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>

            <button
              type="button"
              onClick={onOpenPortal}
              style={{
                minHeight: 48,
                padding: '0 20px',
                borderRadius: 12,
                border: '1px solid #3f3f46',
                background: 'rgba(255, 255, 255, 0.06)',
                color: '#f4f4f5',
                fontSize: 14.5,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {isAuthenticated ? 'Enter Cloud Portal' : 'Sign in to Cloud Portal'}
            </button>

            <a
              href="/present-home/"
              style={{
                minHeight: 48,
                padding: '0 18px',
                borderRadius: 12,
                border: '1px solid #27272a',
                display: 'inline-flex',
                alignItems: 'center',
                color: '#d4d4d8',
                textDecoration: 'none',
                fontSize: 14.5,
                fontWeight: 500,
              }}
            >
              Present Home
            </a>
          </div>

          <p style={{ fontSize: 13, color: '#71717a', fontFamily: "'JetBrains Mono', ui-monospace, monospace" }}>
            Provides <code>present</code>, shorthand <code>prsnt</code>, and hook-compatible <code>total-recall</code>. Works 100% offline for local project memory.
          </p>
        </section>

        <section id="quickstart" style={{ marginTop: 72 }}>
          <div style={{ marginBottom: 24 }}>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 500, letterSpacing: '-0.025em', margin: '0 0 8px' }}>
              60-second fresh-session proof
            </h2>
            <p style={{ color: '#a1a1aa', fontSize: 14.5, margin: 0 }}>
              Run these four commands in any project directory — no account, daemon, or API key required.
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: 16,
            }}
          >
            {DEMO_STEPS.map(step => (
              <article
                key={step.window}
                style={{
                  padding: 20,
                  borderRadius: 14,
                  border: '1px solid #27272a',
                  background: '#111114',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <span
                  style={{
                    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                    fontSize: 12,
                    color: '#a1a1aa',
                  }}
                >
                  {step.window}
                </span>
                <h3 style={{ fontSize: 16, fontWeight: 500, margin: 0, color: '#f4f4f5' }}>{step.title}</h3>
                <pre
                  style={{
                    margin: 0,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#09090b',
                    border: '1px solid #1f1f23',
                    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                    fontSize: 12,
                    color: '#e4e4e7',
                    overflowX: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {step.cmd}
                </pre>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: '#a1a1aa' }}>{step.detail}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="architecture" style={{ marginTop: 72 }}>
          <div style={{ marginBottom: 24 }}>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 500, letterSpacing: '-0.025em', margin: '0 0 8px' }}>
              Minimal Sheer Surface architecture
            </h2>
            <p style={{ color: '#a1a1aa', fontSize: 14.5, margin: 0 }}>
              Strict separation between portable local memory, Auth-isolated secrets, and peer-to-peer capability plugins.
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: 16,
            }}
          >
            {CORE_CAPABILITIES.map(item => (
              <article
                key={item.title}
                style={{
                  padding: 24,
                  borderRadius: 14,
                  border: '1px solid #27272a',
                  background: 'rgba(17, 17, 20, 0.86)',
                }}
              >
                <h3 style={{ fontSize: 16.5, fontWeight: 500, margin: '0 0 10px', color: '#ffffff' }}>{item.title}</h3>
                <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: '#a1a1aa' }}>{item.body}</p>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer
        style={{
          borderTop: '1px solid #27272a',
          padding: '28px 24px',
          color: '#71717a',
          fontSize: 13,
        }}
      >
        <div
          style={{
            maxWidth: 1080,
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <span>Present · MIT Open-Core · {BRAND.domain || 'present.gregiteen.xyz'}</span>
          <div style={{ display: 'flex', gap: 18 }}>
            <a href="https://github.com/gregiteen/present" target="_blank" rel="noreferrer" style={{ color: '#a1a1aa', textDecoration: 'none' }}>
              Source &amp; Releases
            </a>
            <a href="https://github.com/gregiteen/present/issues" target="_blank" rel="noreferrer" style={{ color: '#a1a1aa', textDecoration: 'none' }}>
              Support &amp; Security
            </a>
            <button
              type="button"
              onClick={onOpenPortal}
              style={{ background: 'none', border: 'none', padding: 0, color: '#d4d4d8', cursor: 'pointer', fontSize: 13 }}
            >
              Cloud Portal Sign-In
            </button>
          </div>
        </div>
      </footer>
    </div>
  )
}
