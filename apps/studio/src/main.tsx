import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { Shell } from './app/Shell';
import { createQueryClient } from './lib/queryClient';
// Geist and Geist Mono, self-hosted: the packages carry the font files and Vite bundles them with the application.
// Nothing is requested from a third-party host at runtime (test/static.test.mjs).
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './lib/theme'; // applies the stored or pinned theme before the first render
import './index.css';

const qc = createQueryClient();
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={qc}><Shell /></QueryClientProvider>
  </React.StrictMode>,
);
