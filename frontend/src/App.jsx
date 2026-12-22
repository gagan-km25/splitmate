import { useEffect, useState } from 'react';
import { useAuth } from './auth.jsx';
import Login from './components/Login.jsx';
import Register from './components/Register.jsx';
import Dashboard from './components/Dashboard.jsx';
import GroupDetail from './components/GroupDetail.jsx';
import { ResetPasswordPage } from './components/PasswordReset.jsx';

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash || '#/dashboard');
  useEffect(() => {
    const onChange = () => setHash(window.location.hash || '#/dashboard');
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}

export default function App() {
  const { user, loading } = useAuth();
  const hash = useHashRoute();

  if (loading) {
    return (
      <div className="splash">
        <div className="spinner" aria-label="Loading" />
      </div>
    );
  }

  // Password reset links land on /reset-password?token=... — the Express SPA
  // fallback (or Vite dev server) serves the app shell for that path.
  if (window.location.pathname === '/reset-password') {
    return <ResetPasswordPage />;
  }

  if (!user) {
    return hash === '#/register' ? <Register /> : <Login />;
  }

  const groupMatch = hash.match(/^#\/group\/(\d+)/);
  if (groupMatch) {
    return <GroupDetail groupId={Number(groupMatch[1])} />;
  }
  return <Dashboard />;
}
