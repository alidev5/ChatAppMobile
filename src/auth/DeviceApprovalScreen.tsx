import React from 'react';
import { AuthLayout } from './AuthLayout';
import { Button } from '../components/ui';
import { spacing } from '../theme';

export function DeviceApprovalScreen({
  route,
  navigation,
}: {
  route: { params?: { message?: string } };
  navigation: { navigate: (s: string) => void };
}) {
  const message = route.params?.message || 'Waiting for admin approval.';

  return (
    <AuthLayout
      title="Waiting for admin"
      subtitle={message}
      onBack={() => navigation.navigate('Login')}>
      <Button
        title="Back to sign in"
        onPress={() => navigation.navigate('Login')}
        style={{ marginTop: spacing.lg }}
      />
    </AuthLayout>
  );
}
