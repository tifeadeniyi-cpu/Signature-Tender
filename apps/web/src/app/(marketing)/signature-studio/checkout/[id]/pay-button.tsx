'use client';
import { useRouter } from 'next/navigation';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { StudioPaymentDialog, useStudioPayment } from '@/components/studio/payment-dialog';

/** Opens Stripe's payment form in a pop-up on this page; after payment, the download page. */
export function PayButton({ designId, label, price }: { designId: string; label: string; price: string }) {
  const router = useRouter();
  const pay = useStudioPayment();
  return (
    <div className="flex flex-col gap-3">
      {pay.error ? <Alert tone="error">{pay.error}</Alert> : null}
      <Button type="button" size="lg" loading={pay.busy} className="w-full" onClick={() => void pay.start(designId)}>
        <Lock className="size-4" aria-hidden /> {label}
      </Button>
      {pay.payment ? (
        <StudioPaymentDialog
          payment={pay.payment}
          price={price}
          onPaid={(p) => router.push(`/signature-studio/design/${p.designId}?new=1`)}
          onClose={pay.close}
        />
      ) : null}
    </div>
  );
}
