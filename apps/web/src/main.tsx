import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { applyPrefsToDom } from './stores/prefs';
import './styles/global.css';
import './components/Sidebar.css';
import './pages/SettingsPage.css';

// 初始化偏好（主题/字号）后再挂载
applyPrefsToDom();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
