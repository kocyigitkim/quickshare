import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import TrayPanel from './TrayPanel'
import './index.css'

const isTrayView = new URLSearchParams(window.location.search).get('view') === 'tray'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{isTrayView ? <TrayPanel /> : <App />}</React.StrictMode>,
)
