import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Home } from './Home';
import { origins } from './site';
import './paper.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <link rel="canonical" href={origins.website + '/'} />
    <Home />
  </StrictMode>,
);
