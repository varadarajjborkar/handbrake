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
          className="border-line bg-card focus:border-brand mt-2 w-full rounded-lg border px-4 py-3 outline-none"
          placeholder="you@example.com"
        />
        {touched && !emailValid && (
          <p className="text-brand mt-1 text-sm">Enter a valid email address.</p>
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
          className="border-line bg-card focus:border-brand mt-2 w-full rounded-lg border px-4 py-3 outline-none"
          placeholder="07700 900000"
        />
        {touched && !phoneValid && (
          <p className="text-brand mt-1 text-sm">Enter a mobile number.</p>
        )}
      </div>

      <button
        type="submit"
        className="bg-brand hover:bg-brand-dark w-full rounded-lg px-6 py-3 font-semibold text-white transition sm:w-auto"
      >
        Continue to payment
      </button>
    </form>
  );
}
