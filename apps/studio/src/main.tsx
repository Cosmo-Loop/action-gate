import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { Shell } from './app/Shell';
import { createQueryClient } from './lib/queryClient';
import './index.css';

const qc = createQueryClient();
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={qc}><Shell /></QueryClientProvider>
  </React.StrictMode>,
);
