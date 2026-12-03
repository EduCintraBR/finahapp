/**
 * Dados de seed. Usuários e cartões vêm de variáveis de ambiente (nunca commitar senhas).
 * aliases: termos que a importação reconhece para sugerir a categoria (minúsculas, sem acento).
 */
export const seedCategories = {
  EXPENSE: [
    { name: 'Moradia',           icon: 'house',          aliases: ['aluguel', 'condominio', 'iptu'] },
    { name: 'Contas da casa',    icon: 'plug',           aliases: ['luz', 'energia', 'agua', 'gas', 'internet', 'celular'] },
    { name: 'Mercado',           icon: 'shopping-cart',  aliases: ['mercado', 'super', 'supermercado', 'feira', 'hortifruti', 'padaria'] },
    { name: 'Alimentação fora',  icon: 'utensils',       aliases: ['restaurante', 'ifood', 'delivery', 'lanche', 'almoco', 'jantar'] },
    { name: 'Transporte',        icon: 'car',            aliases: ['gasolina', 'combustivel', 'uber', '99', 'estacionamento', 'pedagio'] },
    { name: 'Saúde',             icon: 'heart-pulse',    aliases: ['farmacia', 'remedio', 'consulta', 'exame', 'plano de saude'] },
    { name: 'Filhos',            icon: 'baby',           aliases: ['fralda', 'pediatra', 'escola', 'creche'] },
    { name: 'Educação',          icon: 'graduation-cap', aliases: ['curso', 'livro', 'faculdade'] },
    { name: 'Lazer',             icon: 'party-popper',   aliases: ['cinema', 'passeio', 'bar', 'show'] },
    { name: 'Assinaturas',       icon: 'repeat',         aliases: ['netflix', 'spotify', 'streaming', 'assinatura', 'prime'] },
    { name: 'Compras',           icon: 'shopping-bag',   aliases: ['roupa', 'loja', 'amazon', 'shopee', 'mercado livre'] },
    { name: 'Casa e manutenção', icon: 'wrench',         aliases: ['reforma', 'conserto', 'movel', 'eletro'] },
    { name: 'Cuidados pessoais', icon: 'sparkles',       aliases: ['cabelo', 'barbeiro', 'salao', 'academia'] },
    { name: 'Presentes',         icon: 'gift',           aliases: ['presente', 'aniversario'] },
    { name: 'Viagens',           icon: 'plane',          aliases: ['viagem', 'hotel', 'passagem', 'airbnb'] },
    { name: 'Tarifas e juros',   icon: 'receipt',        aliases: ['iof', 'anuidade', 'juros', 'tarifa', 'multa'] },
    { name: 'Outros',            icon: 'circle-ellipsis', aliases: [] },
    { name: 'A classificar',     icon: 'circle-help',    aliases: [] }, // fallback da importação
  ],
  INCOME: [
    { name: 'Salário CLT',    icon: 'briefcase',     aliases: ['salario', 'clt'] },
    { name: 'Renda PJ',       icon: 'building-2',    aliases: ['pj', 'nota', 'prolabore'] },
    { name: 'Renda extra',    icon: 'coins',         aliases: ['extra', 'freela', 'venda'] },
    { name: 'Outras receitas', icon: 'circle-plus',  aliases: ['reembolso', 'presente recebido'] },
  ],
} as const;
