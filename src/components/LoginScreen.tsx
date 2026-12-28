import { ArrowRight, BarChart3, BookOpenCheck, ShieldCheck, UploadCloud } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext.tsx';

export function LoginScreen() {
  const { loginWithGoogle, cancelLogin, signingIn, waitingExternalAuth, authError } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F14] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="w-full max-w-6xl mx-auto px-5 sm:px-6 py-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-emerald-500 text-slate-950 font-extrabold text-sm flex items-center justify-center tracking-tight shrink-0">
            DV
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight leading-none whitespace-nowrap">Diário Vivo</div>
            <div className="hidden sm:block text-xs text-slate-500 dark:text-slate-400 mt-0.5 whitespace-nowrap">
              Cockpit & Gestão de Performance
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loginWithGoogle()}
          disabled={signingIn}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-emerald-500 text-white dark:text-slate-950 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold hover:opacity-90 disabled:opacity-60 transition whitespace-nowrap shrink-0"
        >
          {signingIn ? 'Entrando...' : 'Entrar com Google'}
          <ArrowRight className="w-4 h-4" />
        </button>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-5 sm:px-6 py-10 lg:py-20 grid lg:grid-cols-12 gap-10 lg:gap-12 items-center">
        <div className="lg:col-span-7 space-y-6">
          <h1 className="text-4xl lg:text-5xl font-extrabold tracking-tight leading-[1.1]">
            Seu diário de trading, estatísticas e auditoria de operacionais na nuvem.
          </h1>
          <p className="text-base lg:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
            Versão web multiusuário do Diário Vivo para testadores. Cada conta mantém seus próprios
            workspaces, operações, fichas técnicas, playbooks e importações do Profit isolados na nuvem.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => void loginWithGoogle()}
              disabled={signingIn}
              className="inline-flex items-center gap-2.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-6 py-3 text-sm font-bold hover:opacity-90 disabled:opacity-60 transition"
            >
              {waitingExternalAuth
                ? 'Aguardando login no navegador...'
                : signingIn
                  ? 'Abrindo login...'
                  : 'Começar com Google'}
              <ArrowRight className="w-4 h-4" />
            </button>
            {waitingExternalAuth && (
              <button
                type="button"
                onClick={cancelLogin}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-3 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                Cancelar
              </button>
            )}
          </div>

          {waitingExternalAuth && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 px-4 py-3 text-xs max-w-xl leading-relaxed">
              Abrimos seu navegador padrão (Chrome/Edge/Brave) para login seguro com Google. Clique em{' '}
              <strong>Continuar com Google</strong> lá e volte para cá automaticamente.
            </div>
          )}

          {authError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 px-4 py-3 text-sm max-w-xl">
              {authError}
            </div>
          )}

          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl pt-3 border-t border-slate-200 dark:border-slate-800/80">
            Ao iniciar uma sessão no <strong>Ao Vivo</strong>, o app captura uma ou múltiplas telas pelo navegador,
            acompanha cada trade com IA e voz em tempo real (tempo, contratos, pontos, <strong>MEP</strong> e{' '}
            <strong>MEN</strong>) e alimenta a planilha automaticamente. Os vídeos gravados ficam salvos localmente em{' '}
            <strong>.webm</strong> (e você também pode vincular pasta local ou links de nuvem na aba Replays).
          </p>
        </div>

        <div className="lg:col-span-5 grid gap-3">
          {[
            {
              icon: BarChart3,
              title: 'Painel Estatístico Completo',
              desc: 'Curva de capital em R$ ou múltiplos R, drawdown, matriz 2x2 (Gain Bom vs Gain Ruim), MEP/MEN, mapa de calor e mais de 20 recortes.',
            },
            {
              icon: UploadCloud,
              title: 'Leitor de Print & CSV do Profit',
              desc: 'Cole prints com Ctrl+V para extração automática revisável ou importe grades CSV com regra de custos sem duplo desconto.',
            },
            {
              icon: BookOpenCheck,
              title: 'Arquiteto de Operacionais',
              desc: 'Assistente em 6 passos, ditado por voz, biblioteca pronta (incluindo os 4 setups do E-book WDO) e teste de estresse com IA.',
            },
            {
              icon: ShieldCheck,
              title: 'Espaço Privado por Testador',
              desc: 'Cada usuário autenticado acessa exclusivamente seus próprios workspaces, operações, check-ins e regras de risco.',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 flex gap-3.5"
              >
                <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800/80 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <Icon className="w-4.5 h-4.5" />
                </div>
                <div>
                  <div className="text-sm font-bold">{item.title}</div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">{item.desc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </main>
    </div>
  );
}
