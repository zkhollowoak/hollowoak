import './styles.css';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

export const Logo = () => (
  <a className="logo" href="/">
    <svg viewBox="0 0 22 26" aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M1 26C4 20 4 7 3 0h16c-1 7-1 20 2 26zM11 7c-3 0-4.500 4-4.500 7.500S8 20 11 20s4.500-2 4.500-5.500S14 7 11 7z" />
    </svg>
    Hollowoak
  </a>
);

export const Footer = () => (
  <footer>
    <div className="wrap">
      <p>Hollowoak is an independent, unaudited project. It is not made, backed or reviewed by Robinhood. Only use what you can afford to lose.</p>
      <nav style={{ display: 'flex', gap: 24 }}><a href="/live.html">Live</a><a href="/docs.html">Docs</a><a href="https://github.com/zkhollowoak/hollowoak">GitHub</a><a href="https://x.com/zkHollowOAK">X</a></nav>
    </div>
  </footer>
);

export const mount = (node: ReactNode) => createRoot(document.getElementById('root')!).render(node);
