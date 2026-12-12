import { redirect } from 'next/navigation';

/** Sign Documents: Sign for Yourself is the default mode. */
export default function SignDocumentsPage() {
  redirect('/app/sign/self');
}
