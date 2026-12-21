import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initToken } from './api';
import { App } from './App';
import { applyTheme, storedTheme } from './theme';
import './styles.css';

// before anything renders: take the token out of the address bar, apply the saved theme
initToken();
applyTheme(storedTheme());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
