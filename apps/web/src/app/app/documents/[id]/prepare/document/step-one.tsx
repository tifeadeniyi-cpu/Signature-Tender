'use client';
import { useCallback, useState, useTransition, type ComponentProps } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionState } from '@/lib/action-result';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FormStatus } from '@/components/ui/form-status';
import { SignInRequirement } from '@/components/documents/sign-in-reward';
import { rewardFor, type RewardPolicyView } from '@/components/documents/reward-preview';
import { SignersEditor } from '../signers/signers-editor';
import { patchSettingsAction } from '../../../actions';

export function StepOneRecipientsAndOptions({
  documentId,
  disabled,
  editor,
  policy,
  senderEmail,
  initialSignIn,
  initialSubject,
  initialMessage,
  defaultSubject,
}: {
  documentId: string;
  disabled: boolean;
  editor: Omit<ComponentProps<typeof SignersEditor>, 'embedded' | 'onRecipientsChange'>;
  policy: RewardPolicyView;
  senderEmail: string;
  initialSignIn: boolean;
  initialSubject: string;
  initialMessage: string;
  defaultSubject: string;
}) {
  const router = useRouter();
  const [people, setPeople] = useState(
    editor.initial.map((r) => ({ role: r.role as string, email: r.email })),
  );
  const onPeople = useCallback((r: { role: string; email: string }[]) => setPeople(r), []);
  const [signIn, setSignIn] = useState(initialSignIn);
  const [subject, setSubject] = useState(initialSubject);
  const [message, setMessage] = useState(initialMessage);
  const [state, setState] = useState<ActionState>(null);
  const [pending, start] = useTransition();

  const toggleSignIn = (v: boolean) => {
    setSignIn(v);
    start(async () => {
      const res = await patchSettingsAction(documentId, { requireAccountSignIn: v });
      if (!res?.ok) {
        setSignIn(!v);
        setState(res);
      } else router.refresh();
    });
  };
  const saveMessage = () =>
    start(async () => {
      setState(
        await patchSettingsAction(documentId, { emailSubject: subject.trim() || null }, message),
      );
    });

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
      <SignersEditor {...editor} embedded onRecipientsChange={onPeople} />
      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader title="Signing options" />
          <SignInRequirement
            checked={signIn}
            onChange={toggleSignIn}
            reward={rewardFor(policy, people, senderEmail)}
            disabled={disabled || pending}
          />
        </Card>
        <Card>
          <CardHeader title="Message" description="What recipients see in the invitation email." />
          <fieldset disabled={disabled || pending} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm font-medium text-heading">
              Email subject
              <input
                value={subject}
                maxLength={200}
                placeholder={defaultSubject}
                onChange={(e) => setSubject(e.target.value)}
                className="h-10 rounded-lg border border-border px-3 font-normal"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium text-heading">
              Message (optional)
              <textarea
                rows={4}
                maxLength={2000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Please review and sign at your convenience."
                className="rounded-lg border border-border px-3 py-2 font-normal"
              />
            </label>
            <FormStatus state={state} />
            <Button type="button" variant="secondary" onClick={saveMessage} loading={pending}>
              Save message
            </Button>
          </fieldset>
        </Card>
      </div>
    </div>
  );
}
