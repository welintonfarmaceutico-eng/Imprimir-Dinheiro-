// Manutenção automática do Jarvis: limpeza de dados antigos, cópia de segurança e por onde chegam os avisos.
import { hojeLocal, horaLocal } from "./fuso.js";

const DIA_MS = 24 * 60 * 60 * 1000;
export const DIAS_GUARDADOS = 90; // conversas e registros mais antigos que isso são apagados
const HORA_LIMPEZA = 3; // de madrugada
const HORA_BACKUP = 9; // domingo de manhã

// ---------- Por onde chegam os avisos (lembretes, resumo, relatórios) ----------
export const CANAIS = { ambos: "Telegram e WhatsApp", telegram: "Só Telegram", whatsapp: "Só WhatsApp" };

export async function preferenciaDeAvisos(armazem) {
  const salvo = (await armazem.obter("config", "avisos"))?.canais;
  return CANAIS[salvo] ? salvo : "ambos";
}

export async function definirAvisos(armazem, canais) {
  if (!CANAIS[canais]) throw new Error("Escolha: ambos, telegram ou whatsapp.");
  await armazem.salvar("config", "avisos", { canais });
  return { canais, descricao: CANAIS[canais] };
}

// Devolve os canais que valem agora. Se o escolhido não estiver conectado, usa o outro
// (para nenhum aviso se perder).
const desligado = (nome) => ({ nome, configurado: false, enviar: async () => {} });
export async function canaisDeAviso(armazem, whatsapp, telegram) {
  const pref = await preferenciaDeAvisos(armazem);
  if (pref === "telegram" && telegram.configurado) return { whatsapp: desligado("whatsapp"), telegram };
  if (pref === "whatsapp" && whatsapp.configurado) return { whatsapp, telegram: desligado("telegram") };
  return { whatsapp, telegram };
}

// ---------- Limpeza de dados antigos ----------
// Finanças, notas, contatos, lembretes ativos e o progresso da escola NUNCA são apagados.
const quando = (v) => {
  const t = v?.atualizadaEm ?? v?.em ?? v?.criadoEm;
  return typeof t === "number" ? t : Date.parse(t || "") || 0;
};
const REGRAS = [
  { colecao: "conversas", dias: DIAS_GUARDADOS },
  { colecao: "telegram-recebidas", dias: 30 },
  { colecao: "whatsapp-enviados", dias: DIAS_GUARDADOS },
  { colecao: "telegram-enviados", dias: DIAS_GUARDADOS },
  { colecao: "resumo-diario", dias: DIAS_GUARDADOS, peloId: true },
  { colecao: "resumo-diario-telegram", dias: DIAS_GUARDADOS, peloId: true },
  { colecao: "confirmacoes", dias: 1 },
  { colecao: "senha-erros", dias: 1 },
  { colecao: "google-estados", dias: 1 },
  { colecao: "pc-respostas", dias: 0, tudo: true }, // respostas do PC só servem por segundos
];

export async function limparAntigos(armazem, agora = new Date()) {
  const apagados = {};
  for (const r of REGRAS) {
    const corte = agora.getTime() - r.dias * DIA_MS;
    for (const { id, valor } of await armazem.listarComId(r.colecao)) {
      const data = r.peloId ? Date.parse(`${id}T12:00:00`) || 0 : quando(valor);
      if (r.tudo || (data && data < corte)) {
        await armazem.apagar(r.colecao, id);
        apagados[r.colecao] = (apagados[r.colecao] || 0) + 1;
      }
    }
  }
  // Lembretes já feitos (e que não se repetem) com mais de 90 dias.
  const corte = agora.getTime() - DIAS_GUARDADOS * DIA_MS;
  for (const { id, valor } of await armazem.listarComId("lembretes")) {
    if (valor?.concluido && !valor.repetir && Date.parse(valor.quando || "") < corte) {
      await armazem.apagar("lembretes", id);
      apagados.lembretes = (apagados.lembretes || 0) + 1;
    }
  }
  return apagados;
}

// ---------- Cópia de segurança ----------
// Só os dados da pessoa. Senhas, chaves e ligações (Google, PC, Telegram) ficam de fora.
const COLECOES_BACKUP = ["notas", "lembretes", "transacoes", "contatos", "provas", "estudos", "conquistas", "uso-ia"];
const CONFIGS_BACKUP = ["resumo", "uso-limite", "cidade", "avisos"];

export async function montarBackup(armazem, agora = new Date()) {
  const colecoes = {};
  for (const c of COLECOES_BACKUP) colecoes[c] = Object.fromEntries((await armazem.listarComId(c)).map(({ id, valor }) => [id, valor]));
  const config = {};
  for (const id of CONFIGS_BACKUP) {
    const v = await armazem.obter("config", id);
    if (v) config[id] = v;
  }
  colecoes.config = config;
  const contagem = Object.fromEntries(Object.entries(colecoes).map(([k, v]) => [k, Object.keys(v).length]));
  return { jarvis: "copia-de-seguranca", versao: 1, criadaEm: agora.toISOString(), contagem, colecoes };
}

export const nomeDoBackup = (agora = new Date()) => `jarvis-copia-${hojeLocal(agora)}.json`;

// Recupera uma cópia: grava de volta os itens do arquivo, sem apagar o que já existe.
// Só aceita as coleções da cópia (nada de chaves, senhas ou ligações).
export async function restaurarBackup(armazem, backup) {
  if (backup?.jarvis !== "copia-de-seguranca" || typeof backup.colecoes !== "object") throw new Error("Esse arquivo não é uma cópia de segurança do Jarvis.");
  const restaurados = {};
  for (const c of COLECOES_BACKUP) {
    const itens = backup.colecoes[c];
    if (!itens || typeof itens !== "object") continue;
    for (const [id, valor] of Object.entries(itens)) {
      if (!/^[A-Za-z0-9:_.-]{1,120}$/.test(id) || !valor || typeof valor !== "object") continue;
      await armazem.salvar(c, id, valor);
      restaurados[c] = (restaurados[c] || 0) + 1;
    }
  }
  for (const [id, valor] of Object.entries(backup.colecoes.config || {})) {
    if (CONFIGS_BACKUP.includes(id) && valor && typeof valor === "object") await armazem.salvar("config", id, valor);
  }
  return { restaurados };
}

// ---------- Chamada a cada minuto pelo relógio do Jarvis ----------
// Limpeza: uma vez por dia, às 3h. Cópia: todo domingo às 9h, no Telegram (se conectado).
export async function manutencaoAgendada(armazem, telegramApi, agora = new Date()) {
  const registro = (await armazem.obter("config", "manutencao")) || {};
  const hoje = hojeLocal(agora);
  const h = horaLocal(agora);
  const feito = {};

  if (h >= HORA_LIMPEZA && registro.limpezaEm !== hoje) {
    registro.limpezaEm = hoje;
    await armazem.salvar("config", "manutencao", registro);
    feito.limpeza = await limparAntigos(armazem, agora);
  }

  const domingo = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: process.env.TZ || "America/Sao_Paulo" }).format(agora) === "Sun";
  if (domingo && h >= HORA_BACKUP && registro.backupEm !== hoje && telegramApi) {
    const chatId = (await armazem.obter("config", "telegram"))?.chatId;
    if (telegramApi.configurado && chatId) {
      registro.backupEm = hoje;
      await armazem.salvar("config", "manutencao", registro);
      const backup = await montarBackup(armazem, agora);
      const c = backup.contagem;
      await telegramApi.enviarArquivo(chatId, nomeDoBackup(agora), JSON.stringify(backup, null, 1),
        `💾 Cópia de segurança semanal do Jarvis: ${c.transacoes} gastos/ganhos, ${c.notas} notas, ${c.lembretes} lembretes e ${c.contatos} contatos. Guarde este arquivo: com ele dá para recuperar tudo.`);
      feito.backup = true;
    }
  }
  return feito;
}
