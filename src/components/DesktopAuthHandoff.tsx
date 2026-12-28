import { useState } from 'react';
import { ArrowRight, CheckCircle2, ShieldCheck } from 'lucide-react';
import { GoogleAuthProvider, signInWithPopup } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { auth, googleProvider } from '../firebase.ts';

interface DesktopAuthHandoffProps {
  port: number;
  state: string;
}

function submitTokenToDesktop(port: number, state: string, payload: { idToken?: string; accessToken?: string; error?: string }) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = `http://127.0.0.1:${port}/callback`;
  form.style.display = 'none';

  const addField = (name: string, value: string) => {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  };

  addField('state', state);
  if (payload.idToken) addField('idToken', payload.idToken);
  if (payload.accessToken) addField('accessToken', payload.accessToken);
  if (payload.error) addField('error', payload.error);

  document.body.appendChild(form);
  form.submit();
}

export function DesktopAuthHandoff({ port, state }: DesktopAuthHandoffProps) {
  const [status, setStatus] = useState<'idle' | 'signing' | 'forwarding' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleContinue = async () => {
    setErrorMsg(null);
    setStatus('signing');
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const cred = GoogleAuthProvider.credentialFromResult(result);
      const idToken = cred?.idToken || '';
      const accessToken = cred?.accessToken || '';

      if (!idToken && !accessToken) {
        setStatus('error');
        setErrorMsg('O Google não retornou as credenciais de acesso. Tente novamente.');
        return;
      }

      setStatus('forwarding');
      submitTokenToDesktop(port, state, { idToken, accessToken });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err ?? '');
      const code = String((err as { code?: string } | null)?.code ?? '');
      if (code.includes('popup-closed-by-user')) {
        setStatus('idle');
        return;
      }
      if (code.includes('popup-blocked')) {
        setErrorMsg('O navegador bloqueou o pop-up do Google. Permita pop-ups para este site e tente novamente.');
      } else {
        setErrorMsg(raw || 'Não foi possível concluir o login com Google.');
      }
      setStatus('error');
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0F14] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#11161E] p-8 shadow-2xl space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-emerald-500 text-slate-950 font-extrabold text-sm flex items-center justify-center shrink-0">
            DV
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight leading-tight">Conectar Diário Vivo Desktop</h1>
            <p className="text-xs text-slate-400">Autenticação segura via navegador</p>
          </div>
        </div>

        <p className="text-sm text-slate-300 leading-relaxed">
          Clique abaixo para entrar com sua conta Google no seu navegador padrão. Assim que confirmar, o aplicativo
          Windows será conectado automaticamente.
        </p>

        {status === 'forwarding' ? (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 flex items-center gap-3 text-sm text-emerald-300">
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>Login confirmado! Enviando acesso para o Diário Vivo Desktop...</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void handleContinue()}
            disabled={status === 'signing'}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 text-slate-950 px-5 py-3 text-sm font-bold hover:opacity-90 disabled:opacity-60 transition"
          >
            {status === 'signing' ? 'Aguardando Google...' : 'Continuar com Google'}
            <ArrowRight className="w-4 h-4" />
          </button>
        )}

        {errorMsg && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-300 px-4 py-3 text-xs leading-relaxed">
            {errorMsg}
          </div>
        )}

        <div className="pt-4 border-t border-slate-800/80 flex items-center gap-2 text-xs text-slate-500">
          <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>O envio ocorre apenas localmente para o app aberto neste computador.</span>
        </div>
      </div>
    </div>
  );
}
