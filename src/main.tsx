import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { QuickAdd } from './QuickAdd';
import './styles.css';

const quick = new URLSearchParams(location.search).has('quick');
createRoot(document.getElementById('root')!).render(<StrictMode>{quick ? <QuickAdd /> : <App />}</StrictMode>);
