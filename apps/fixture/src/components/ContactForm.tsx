'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function ContactForm({ payHref }: { payHref: string }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [touched, setTouched] = useState(false);

  const emailValid = /.+@.+\..+/.test(email);
  const phoneValid = phone.replace(/\D/g, '').length >= 7;
  const valid = emailValid && phoneValid;

  return (
    <form
      className="mt-8 space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (valid) router.push(payHref);
      }}
    >
      <div>
        <label htmlFor="email" className="block text-sm font-semibold">
          Email address
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="mt-2 w-full rounded-lg border border-line bg-card px-4 py-3 outline-none focus:border-brand"
          placeholder="you@example.com"
        />
        {touched && !emailValid && (
          <p className="mt-1 text-sm text-brand">Enter a valid email address.</p>
        )}
      </div>

      <div>
        <label htmlFor="phone" className="block text-sm font-semibold">
          Mobile number
        </label>
        <input
          id="phone"
          name="phone"
          type="tel"
          autoComplete="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          className="mt-2 w-full rounded-lg border border-line bg-card px-4 py-3 outline-none focus:border-brand"
          placeholder="07700 900000"
        />
        {touched && !phoneValid && <p className="mt-1 text-sm text-brand">Enter a mobile number.</p>}
      </div>

      <button
        type="submit"
        className="w-full rounded-lg bg-brand px-6 py-3 font-semibold text-white transition hover:bg-brand-dark sm:w-auto"
      >
        Continue to payment
      </button>
    </form>
  );
}
