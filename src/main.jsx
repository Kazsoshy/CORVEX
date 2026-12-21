import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { OfflineProvider } from './offline/OfflineProvider.jsx';
import { PreferencesProvider } from './settings/PreferencesProvider.jsx';
import { I18nProvider } from './i18n/I18nProvider.jsx';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import './styles.css';
import './modern-overrides.css';
import './customer-portal.css';
import './styles/accessibility.css';
import './styles/mobile-typography.css';
import './styles/kpi-alignment.css';
import './styles/filter-alignment.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <PreferencesProvider>
      <I18nProvider>
        <OfflineProvider>
          <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <App />
          </BrowserRouter>
        </OfflineProvider>
      </I18nProvider>
    </PreferencesProvider>
  </React.StrictMode>,
);
