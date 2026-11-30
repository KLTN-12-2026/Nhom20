import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

import { authApi } from '@/modules/xac-thuc/api/auth.api';
import { useAuthStore } from '@/stores/auth.store';

type VerificationState = 'checking' | 'valid' | 'invalid';

interface RoleRouteGuardProps {
  allowedRoles: string[];
  children: ReactNode;
}

export default function RoleRouteGuard({
  allowedRoles,
  children,
}: RoleRouteGuardProps) {
  const location = useLocation();
  const accessToken = useAuthStore((state) => state.accessToken);
  const user = useAuthStore((state) => state.user);
  const setSession = useAuthStore((state) => state.setSession);
  const clearSession = useAuthStore((state) => state.clearSession);
  const allowedRoleKey = [...allowedRoles].sort().join(',');

  // Nếu đã có user trong store, tin tưởng luôn — không cần gọi lại API.
  const alreadyValid = Boolean(
    accessToken &&
      user &&
      user.roles.some((role) => allowedRoleKey.split(',').includes(role)),
  );

  const [verification, setVerification] = useState<VerificationState>(
    alreadyValid ? 'valid' : accessToken ? 'checking' : 'invalid',
  );

  useEffect(() => {
    // Đã xác thực rồi thì bỏ qua, không gọi API nữa.
    if (alreadyValid) {
      setVerification('valid');
      return;
    }

    let active = true;

    if (!accessToken) {
      setVerification('invalid');
      return () => {
        active = false;
      };
    }

    setVerification('checking');
    void authApi
      .getMe()
      .then((response) => {
        if (!active) return;
        setSession(accessToken, response.data);
        const isAllowed = response.data.roles.some((role) =>
          allowedRoleKey.split(',').includes(role),
        );
        setVerification(isAllowed ? 'valid' : 'invalid');
      })
      .catch(() => {
        if (!active) return;
        clearSession();
        setVerification('invalid');
      });

    return () => {
      active = false;
    };
  }, [accessToken, allowedRoleKey, alreadyValid, clearSession, setSession]);

  if (verification === 'checking') {
    return (
      <div className="min-vh-100 d-flex align-items-center justify-content-center">
        <div className="spinner-border text-primary" role="status">
          <span className="visually-hidden">Đang kiểm tra quyền truy cập...</span>
        </div>
      </div>
    );
  }

  if (!accessToken || !user || verification === 'invalid') {
    return (
      <Navigate
        to="/dang-nhap"
        replace
        state={{ from: location.pathname }}
      />
    );
  }

  return children;
}
