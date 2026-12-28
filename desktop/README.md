# Diário Vivo Desktop (Windows)

Aplicativo desktop oficial do **Diário Vivo** em Electron para Windows, conectado à nuvem (Firebase Auth/Firestore + API de IA) com:

- **Conexão automática dos 4 monitores por Workspace** (configure 1 única vez — sem botão "Conectar" e sem pop-up do Chrome).
- **Replays locais automáticos** salvos direto em `Documentos\DiarioVivo\Replays\<workspace>\` e reproduzidos direto na aba **Replays** sem precisar vincular pasta.
- **Auto-Update automático via GitHub Releases** (`electron-updater`), já configurado para funcionar **sem certificado digital** (`verifyUpdateCodeSignature: false`).

---

## Como gerar o instalador `.exe` (2 formas)

### Forma 1 — Automática pelo GitHub Actions (Recomendada)
1. Sincronize este projeto com o seu repositório no GitHub.
2. Em `desktop/desktop.config.json`, confirme que `appUrl` aponta para a URL publicada do seu Diário Vivo (ou seu domínio próprio, ex.: `https://app.diariovivo.com.br`).
3. Crie uma tag de versão (ex.: `v1.0.0`) e envie para o GitHub — ou rode manualmente a workflow **Build Diário Vivo Desktop (Windows)** na aba **Actions**.
4. Em ~3 minutos, o GitHub cria a Release com `DiarioVivo-Setup-1.0.0.exe` e `latest.yml`.

### Como lançar uma atualização automática depois
1. Suba a versão criando uma nova tag (ex.: `v1.0.1`).
2. O GitHub Actions gera e publica o novo `.exe` + `latest.yml`.
3. Todos os clientes com o Diário Vivo instalado recebem o banner **"Nova versão disponível → Reiniciar e atualizar"** automaticamente.

### Forma 2 — Gerar localmente no seu Windows
```bash
cd desktop
npm install
npm run build:win
```
O instalador será criado em `desktop/dist/DiarioVivo-Setup-1.0.0.exe`.

> **Aviso do Windows SmartScreen (sem certificado digital):** na primeira instalação, o Windows pode exibir "O Windows protegeu o computador". Basta orientar o usuário a clicar em **Mais informações → Executar assim mesmo**. Quando quiser remover esse aviso no futuro, basta ativar o Azure Trusted Signing ou certificado EV.
