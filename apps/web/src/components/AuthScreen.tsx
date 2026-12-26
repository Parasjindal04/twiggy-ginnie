'use client';

import { useState } from 'react';
import { ALLERGENS, CITIES, DIETS, type UserProfile } from '@twiggy/shared';
import { Sparkles, ShieldCheck } from 'lucide-react';
import { api, setStoredToken } from '@/api';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'demo' | 'login' | 'signup'>('demo');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [diet, setDiet] = useState('veg');
  const [allergens, setAllergens] = useState<string[]>(['peanut']);
  const [budget, setBudget] = useState(500);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await api.login(email, password);
        setStoredToken(res.token);
        onAuthenticated(res.user);
      } else if (mode === 'signup') {
        const res = await api.signup({
          email,
          password,
          name,
          city,
          diet,
          allergens,
          budget,
        });
        setStoredToken(res.token);
        onAuthenticated(res.user);
      } else {
        const res = await api.createDemoToken({
          diet,
          allergens,
          city,
          budget,
          name: name.trim() || undefined,
        });
        setStoredToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-orange-50 via-[#FAF8F5] to-amber-50">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl border border-stone-200/80 p-7">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-11 h-11 rounded-2xl bg-[#E65100] text-white flex items-center justify-center shadow-md shadow-orange-200">
            <Sparkles className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-stone-900">Twiggy Genie</h1>
            <p className="text-xs text-stone-500 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              MCP-powered AI ordering with code-enforced guardrails
            </p>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1 bg-stone-100 p-1 rounded-xl mt-6 mb-5 text-sm font-medium">
          {(['demo', 'login', 'signup'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`py-2 rounded-lg transition cursor-pointer ${
                mode === m
                  ? 'bg-white text-stone-900 shadow-sm'
                  : 'text-stone-500 hover:text-stone-700'
              }`}
            >
              {m === 'demo' ? 'Quick Demo' : m === 'login' ? 'Log In' : 'Sign Up'}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          {(mode === 'signup' || mode === 'demo') && (
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">
                Name {mode === 'demo' && '(optional)'}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required={mode === 'signup'}
                placeholder="Aarav Sharma"
                className="w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
              />
            </div>
          )}

          {(mode === 'login' || mode === 'signup') && (
            <>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
              </div>
            </>
          )}

          {(mode === 'demo' || mode === 'signup') && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">City</label>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full rounded-xl border border-stone-200 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400"
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">Diet</label>
                  <select
                    value={diet}
                    onChange={(e) => setDiet(e.target.value)}
                    className="w-full rounded-xl border border-stone-200 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400"
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d === 'jain' ? 'Jain' : d === 'nonveg' ? 'Non-veg' : d[0]!.toUpperCase() + d.slice(1)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1.5">
                  Blocked Allergens
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGENS.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a)}
                        className={`px-2.5 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                          active
                            ? 'bg-rose-50 border-rose-300 text-rose-700'
                            : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                        }`}
                      >
                        {a.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1">
                  Default Budget (₹)
                </label>
                <input
                  type="number"
                  min={100}
                  max={50000}
                  step={50}
                  value={budget}
                  onChange={(e) => setBudget(Number(e.target.value) || 500)}
                  className="w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
                />
              </div>
            </>
          )}

          {error && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-[#E65100] hover:bg-[#cc4700] disabled:opacity-60 text-white font-semibold py-2.5 text-sm shadow-sm transition cursor-pointer"
          >
            {loading
              ? 'Connecting...'
              : mode === 'demo'
                ? 'Start Ordering with Genie'
                : mode === 'login'
                  ? 'Log In'
                  : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
