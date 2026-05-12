#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const REVENUE_MODELS = [
  "saas-subscription",
  "usage-based",
  "marketplace-commission",
  "freemium",
  "enterprise-license",
  "per-seat",
  "transaction-fee",
  "hybrid",
] as const;

const FUNDING_STAGES = [
  "pre-seed",
  "seed",
  "series-a",
  "series-b",
  "series-c-plus",
  "bootstrapped",
] as const;

interface RevenueProjection {
  month: number;
  mrr: number;
  arr: number;
  customers: number;
  churn_rate: number;
  net_new_mrr: number;
  cumulative_revenue: number;
}

interface UnitEconomics {
  cac: number;
  ltv: number;
  ltv_cac_ratio: number;
  payback_months: number;
  arpu: number;
  gross_margin_pct: number;
  monthly_churn_pct: number;
  expansion_rate_pct: number;
  contribution_margin: number;
}

interface CapTableEntry {
  stakeholder: string;
  shares: number;
  ownership_pct: number;
  type: string;
  invested: number;
  valuation_at_entry: number;
}

interface FundingScenario {
  stage: string;
  raise_amount: number;
  pre_money_valuation: number;
  post_money_valuation: number;
  dilution_pct: number;
  new_shares: number;
  investor_ownership_pct: number;
  implied_arr_multiple: number;
}

interface BreakEvenAnalysis {
  monthly_fixed_costs: number;
  variable_cost_per_unit: number;
  revenue_per_unit: number;
  break_even_units: number;
  break_even_revenue: number;
  months_to_break_even: number;
  current_monthly_revenue: number;
  current_monthly_costs: number;
  monthly_burn: number;
  runway_months: number;
}

function buildRevenueProjection(
  starting_mrr: number,
  monthly_growth_pct: number,
  starting_customers: number,
  arpu: number,
  churn_pct: number,
  months: number
): RevenueProjection[] {
  const projections: RevenueProjection[] = [];
  let mrr = starting_mrr;
  let customers = starting_customers;
  let cumulative = 0;

  for (let m = 1; m <= months; m++) {
    const churned = Math.round(customers * (churn_pct / 100));
    const growth = mrr * (monthly_growth_pct / 100);
    const net_new = growth;
    mrr = mrr + net_new - churned * arpu;
    if (mrr < 0) mrr = 0;
    customers = Math.max(0, customers + Math.round(growth / arpu) - churned);
    cumulative += mrr;

    projections.push({
      month: m,
      mrr: Math.round(mrr),
      arr: Math.round(mrr * 12),
      customers,
      churn_rate: churn_pct,
      net_new_mrr: Math.round(net_new),
      cumulative_revenue: Math.round(cumulative),
    });
  }
  return projections;
}

function calculateUnitEconomics(
  arpu: number,
  monthly_churn_pct: number,
  cac: number,
  gross_margin_pct: number,
  expansion_rate_pct: number
): UnitEconomics {
  const net_churn = Math.max(0.1, monthly_churn_pct - expansion_rate_pct);
  const avg_lifetime_months = 1 / (net_churn / 100);
  const ltv = arpu * avg_lifetime_months * (gross_margin_pct / 100);
  const ltv_cac_ratio = cac > 0 ? ltv / cac : 0;
  const payback_months = cac > 0 ? Math.ceil(cac / (arpu * (gross_margin_pct / 100))) : 0;
  const contribution_margin = arpu * (gross_margin_pct / 100) - cac / avg_lifetime_months;

  return {
    cac,
    ltv: Math.round(ltv),
    ltv_cac_ratio: Math.round(ltv_cac_ratio * 10) / 10,
    payback_months,
    arpu,
    gross_margin_pct,
    monthly_churn_pct,
    expansion_rate_pct,
    contribution_margin: Math.round(contribution_margin),
  };
}

function buildCapTable(
  founders: { name: string; shares: number }[],
  option_pool_pct: number,
  rounds: { name: string; invested: number; valuation: number }[]
): CapTableEntry[] {
  const entries: CapTableEntry[] = [];
  let total_shares = founders.reduce((sum, f) => sum + f.shares, 0);

  // Option pool
  const option_shares = Math.round(total_shares * (option_pool_pct / (100 - option_pool_pct)));
  total_shares += option_shares;

  // Add investor rounds
  for (const round of rounds) {
    const ownership_pct = round.invested / (round.valuation + round.invested);
    const new_shares = Math.round((total_shares * ownership_pct) / (1 - ownership_pct));
    total_shares += new_shares;

    entries.push({
      stakeholder: round.name,
      shares: new_shares,
      ownership_pct: 0,
      type: "preferred",
      invested: round.invested,
      valuation_at_entry: round.valuation,
    });
  }

  // Add founders
  for (const f of founders) {
    entries.push({
      stakeholder: f.name,
      shares: f.shares,
      ownership_pct: 0,
      type: "common",
      invested: 0,
      valuation_at_entry: 0,
    });
  }

  // Option pool entry
  entries.push({
    stakeholder: "Employee Option Pool",
    shares: option_shares,
    ownership_pct: 0,
    type: "options",
    invested: 0,
    valuation_at_entry: 0,
  });

  // Calculate percentages
  for (const e of entries) {
    e.ownership_pct = Math.round((e.shares / total_shares) * 1000) / 10;
  }

  return entries.sort((a, b) => b.ownership_pct - a.ownership_pct);
}

function modelFundingScenario(
  current_arr: number,
  raise_amount: number,
  stage: string,
  existing_shares: number
): FundingScenario {
  const multiples: Record<string, number> = {
    "pre-seed": 20,
    seed: 25,
    "series-a": 15,
    "series-b": 12,
    "series-c-plus": 10,
    bootstrapped: 8,
  };

  const arr_multiple = multiples[stage] || 15;
  const pre_money = Math.max(raise_amount * 2, current_arr * arr_multiple);
  const post_money = pre_money + raise_amount;
  const dilution = (raise_amount / post_money) * 100;
  const new_shares = Math.round(existing_shares * (dilution / (100 - dilution)));

  return {
    stage,
    raise_amount,
    pre_money_valuation: Math.round(pre_money),
    post_money_valuation: Math.round(post_money),
    dilution_pct: Math.round(dilution * 10) / 10,
    new_shares,
    investor_ownership_pct: Math.round(dilution * 10) / 10,
    implied_arr_multiple: current_arr > 0 ? Math.round((pre_money / current_arr) * 10) / 10 : 0,
  };
}

function analyzeBreakEven(
  monthly_fixed_costs: number,
  variable_cost_per_unit: number,
  revenue_per_unit: number,
  current_monthly_revenue: number,
  cash_on_hand: number,
  monthly_customer_growth: number
): BreakEvenAnalysis {
  const contribution_per_unit = revenue_per_unit - variable_cost_per_unit;
  const break_even_units = contribution_per_unit > 0 ? Math.ceil(monthly_fixed_costs / contribution_per_unit) : 0;
  const break_even_revenue = break_even_units * revenue_per_unit;
  const current_units = revenue_per_unit > 0 ? Math.floor(current_monthly_revenue / revenue_per_unit) : 0;
  const units_gap = Math.max(0, break_even_units - current_units);
  const months_to_break_even =
    monthly_customer_growth > 0 ? Math.ceil(units_gap / monthly_customer_growth) : units_gap > 0 ? 999 : 0;
  const current_costs = monthly_fixed_costs + current_units * variable_cost_per_unit;
  const monthly_burn = Math.max(0, current_costs - current_monthly_revenue);
  const runway = monthly_burn > 0 ? Math.floor(cash_on_hand / monthly_burn) : 999;

  return {
    monthly_fixed_costs,
    variable_cost_per_unit,
    revenue_per_unit,
    break_even_units,
    break_even_revenue: Math.round(break_even_revenue),
    months_to_break_even,
    current_monthly_revenue,
    current_monthly_costs: Math.round(current_costs),
    monthly_burn: Math.round(monthly_burn),
    runway_months: Math.min(runway, 999),
  };
}

function formatCurrency(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${n}`;
}

const server = new McpServer({
  name: "deckforge-financial-mcp",
  version: "0.1.0",
});

server.tool(
  "build_revenue_projection",
  "Generate month-by-month revenue projections for a pitch deck financial slide. Models MRR, ARR, customer count, and churn over a specified period.",
  {
    starting_mrr: z.number().min(0).describe("Current monthly recurring revenue in dollars"),
    monthly_growth_pct: z.number().min(0).max(200).describe("Expected monthly growth rate as percentage (e.g. 15 for 15%)"),
    starting_customers: z.number().int().min(0).describe("Current number of paying customers"),
    arpu: z.number().min(1).describe("Average revenue per user per month in dollars"),
    churn_pct: z.number().min(0).max(100).describe("Monthly churn rate as percentage (e.g. 5 for 5%)"),
    months: z.number().int().min(3).max(60).describe("Number of months to project (3-60)"),
  },
  async ({ starting_mrr, monthly_growth_pct, starting_customers, arpu, churn_pct, months }) => {
    const projections = buildRevenueProjection(starting_mrr, monthly_growth_pct, starting_customers, arpu, churn_pct, months);
    const final = projections[projections.length - 1];
    const milestones: string[] = [];

    for (const p of projections) {
      if (p.arr >= 1_000_000 && !milestones.some((m) => m.includes("$1M ARR"))) {
        milestones.push(`Month ${p.month}: $1M ARR milestone`);
      }
      if (p.arr >= 10_000_000 && !milestones.some((m) => m.includes("$10M ARR"))) {
        milestones.push(`Month ${p.month}: $10M ARR milestone`);
      }
      if (p.customers >= 1000 && !milestones.some((m) => m.includes("1,000 customers"))) {
        milestones.push(`Month ${p.month}: 1,000 customers`);
      }
    }

    // Summary every quarter
    const quarterly = projections.filter((p) => p.month % 3 === 0 || p.month === months);

    const summary = [
      `Revenue Projection: ${months} months`,
      `Starting: ${formatCurrency(starting_mrr)} MRR, ${starting_customers} customers`,
      `Growth: ${monthly_growth_pct}%/mo | Churn: ${churn_pct}%/mo | ARPU: ${formatCurrency(arpu)}`,
      ``,
      `Quarterly Forecast:`,
      ...quarterly.map(
        (q) =>
          `  Month ${String(q.month).padStart(2)}: ${formatCurrency(q.mrr)} MRR (${formatCurrency(q.arr)} ARR) — ${q.customers} customers`
      ),
      ``,
      `Final: ${formatCurrency(final.mrr)} MRR / ${formatCurrency(final.arr)} ARR`,
      `Cumulative Revenue: ${formatCurrency(final.cumulative_revenue)}`,
      milestones.length > 0 ? `\nMilestones:\n${milestones.map((m) => `  ${m}`).join("\n")}` : "",
    ].join("\n");

    return {
      content: [
        { type: "text", text: summary },
        { type: "text", text: `\n\nFull Projections:\n${JSON.stringify(projections, null, 2)}` },
      ],
    };
  }
);

server.tool(
  "calculate_unit_economics",
  "Calculate SaaS unit economics for a pitch deck — LTV, CAC, LTV/CAC ratio, payback period, and contribution margin. Essential for investor-ready financial slides.",
  {
    arpu: z.number().min(1).describe("Average revenue per user per month in dollars"),
    monthly_churn_pct: z.number().min(0).max(100).describe("Monthly customer churn rate as percentage"),
    cac: z.number().min(0).describe("Customer acquisition cost in dollars"),
    gross_margin_pct: z.number().min(0).max(100).describe("Gross margin as percentage (e.g. 80 for 80%)"),
    expansion_rate_pct: z.number().min(0).max(100).default(0).describe("Monthly expansion revenue rate as percentage (net revenue retention uplift)"),
  },
  async ({ arpu, monthly_churn_pct, cac, gross_margin_pct, expansion_rate_pct }) => {
    const ue = calculateUnitEconomics(arpu, monthly_churn_pct, cac, gross_margin_pct, expansion_rate_pct);

    const health: string[] = [];
    if (ue.ltv_cac_ratio >= 3) health.push("LTV/CAC ratio is healthy (3x+) — strong investor signal");
    else if (ue.ltv_cac_ratio >= 1) health.push("LTV/CAC ratio below 3x — need to improve acquisition efficiency or reduce churn");
    else health.push("LTV/CAC ratio below 1x — unsustainable, burning cash on every customer");

    if (ue.payback_months <= 12) health.push("Payback period under 12 months — efficient capital deployment");
    else if (ue.payback_months <= 18) health.push("Payback period 12-18 months — acceptable for enterprise SaaS");
    else health.push("Payback period over 18 months — may struggle to fund growth");

    if (ue.monthly_churn_pct <= 3) health.push("Monthly churn under 3% — strong retention");
    else if (ue.monthly_churn_pct <= 7) health.push("Monthly churn 3-7% — room for improvement");
    else health.push("Monthly churn above 7% — critical retention issue");

    const nrr = 100 - ue.monthly_churn_pct * 12 + ue.expansion_rate_pct * 12;

    const summary = [
      `Unit Economics Summary`,
      ``,
      `ARPU:               ${formatCurrency(ue.arpu)}/mo`,
      `CAC:                ${formatCurrency(ue.cac)}`,
      `LTV:                ${formatCurrency(ue.ltv)}`,
      `LTV/CAC:            ${ue.ltv_cac_ratio}x`,
      `Payback:            ${ue.payback_months} months`,
      `Gross Margin:       ${ue.gross_margin_pct}%`,
      `Monthly Churn:      ${ue.monthly_churn_pct}%`,
      `Expansion Rate:     ${ue.expansion_rate_pct}%`,
      `Net Revenue Ret:    ~${Math.round(nrr)}%`,
      `Contribution Margin: ${formatCurrency(ue.contribution_margin)}/customer/mo`,
      ``,
      `Health Assessment:`,
      ...health.map((h) => `  ${h}`),
    ].join("\n");

    return {
      content: [
        { type: "text", text: summary },
        { type: "text", text: `\n\nRaw Data:\n${JSON.stringify(ue, null, 2)}` },
      ],
    };
  }
);

server.tool(
  "build_cap_table",
  "Generate a capitalization table showing ownership distribution across founders, investors, and option pool. Models dilution across funding rounds.",
  {
    founders: z
      .array(z.object({ name: z.string().describe("Founder name"), shares: z.number().int().min(1).describe("Number of shares") }))
      .min(1)
      .describe("List of founders with share allocations"),
    option_pool_pct: z.number().min(0).max(30).describe("Employee option pool as percentage of pre-round shares (e.g. 10 for 10%)"),
    rounds: z
      .array(
        z.object({
          name: z.string().describe("Investor or round name (e.g. 'Seed — Sequoia')"),
          invested: z.number().min(0).describe("Amount invested in dollars"),
          valuation: z.number().min(0).describe("Pre-money valuation in dollars"),
        })
      )
      .default([])
      .describe("Funding rounds in chronological order"),
  },
  async ({ founders, option_pool_pct, rounds }) => {
    const table = buildCapTable(founders, option_pool_pct, rounds);
    const total_shares = table.reduce((sum, e) => sum + e.shares, 0);
    const total_invested = table.reduce((sum, e) => sum + e.invested, 0);
    const latest_valuation = rounds.length > 0 ? rounds[rounds.length - 1].valuation + rounds[rounds.length - 1].invested : 0;

    const lines = [
      `Cap Table — ${founders.length} Founders, ${rounds.length} Round(s)`,
      `Total Shares: ${total_shares.toLocaleString()}`,
      `Total Invested: ${formatCurrency(total_invested)}`,
      latest_valuation > 0 ? `Latest Post-Money: ${formatCurrency(latest_valuation)}` : "",
      ``,
      `${"Stakeholder".padEnd(30)} ${"Shares".padStart(12)} ${"Ownership".padStart(10)} ${"Type".padStart(12)} ${"Invested".padStart(12)}`,
      `${"─".repeat(30)} ${"─".repeat(12)} ${"─".repeat(10)} ${"─".repeat(12)} ${"─".repeat(12)}`,
      ...table.map(
        (e) =>
          `${e.stakeholder.padEnd(30)} ${e.shares.toLocaleString().padStart(12)} ${(e.ownership_pct + "%").padStart(10)} ${e.type.padStart(12)} ${e.invested > 0 ? formatCurrency(e.invested).padStart(12) : "—".padStart(12)}`
      ),
    ];

    // Founder dilution warning
    const founder_total = table.filter((e) => e.type === "common").reduce((sum, e) => sum + e.ownership_pct, 0);
    if (founder_total < 50) {
      lines.push(`\nFounder ownership below 50% (${founder_total}%) — consider negotiating higher valuations or smaller rounds.`);
    }

    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

server.tool(
  "model_funding_round",
  "Model a funding scenario — calculate pre/post-money valuation, dilution, new shares issued, and implied ARR multiples for a prospective round.",
  {
    current_arr: z.number().min(0).describe("Current annual recurring revenue in dollars"),
    raise_amount: z.number().min(1).describe("Amount to raise in dollars"),
    stage: z.enum(FUNDING_STAGES).describe("Funding stage"),
    existing_shares: z.number().int().min(1).default(10_000_000).describe("Current total shares outstanding"),
  },
  async ({ current_arr, raise_amount, stage, existing_shares }) => {
    const scenario = modelFundingScenario(current_arr, raise_amount, stage, existing_shares);

    const summary = [
      `Funding Scenario: ${stage.toUpperCase()}`,
      ``,
      `Raise:              ${formatCurrency(scenario.raise_amount)}`,
      `Pre-Money:          ${formatCurrency(scenario.pre_money_valuation)}`,
      `Post-Money:         ${formatCurrency(scenario.post_money_valuation)}`,
      `Dilution:           ${scenario.dilution_pct}%`,
      `New Shares:         ${scenario.new_shares.toLocaleString()}`,
      `Investor Ownership: ${scenario.investor_ownership_pct}%`,
      current_arr > 0 ? `Implied ARR Multiple: ${scenario.implied_arr_multiple}x` : "",
      ``,
      `Benchmarks for ${stage}:`,
    ];

    const benchmarks: Record<string, string[]> = {
      "pre-seed": [
        "Typical raise: $250K–$2M",
        "Typical dilution: 10–20%",
        "Valuation driver: team + TAM",
      ],
      seed: [
        "Typical raise: $1M–$5M",
        "Typical dilution: 15–25%",
        "Valuation driver: early traction + TAM",
      ],
      "series-a": [
        "Typical raise: $5M–$20M",
        "Typical dilution: 15–25%",
        "Valuation driver: $1M+ ARR, clear GTM",
      ],
      "series-b": [
        "Typical raise: $15M–$50M",
        "Typical dilution: 10–20%",
        "Valuation driver: $5M+ ARR, path to profitability",
      ],
      "series-c-plus": [
        "Typical raise: $50M+",
        "Typical dilution: 5–15%",
        "Valuation driver: $20M+ ARR, market leadership",
      ],
      bootstrapped: [
        "Consider revenue-based financing instead of equity",
        "Typical dilution: minimal or none",
        "Valuation driver: profitability + growth rate",
      ],
    };

    summary.push(...(benchmarks[stage] || []).map((b) => `  ${b}`));

    return {
      content: [
        { type: "text", text: summary.join("\n") },
        { type: "text", text: `\n\nRaw Data:\n${JSON.stringify(scenario, null, 2)}` },
      ],
    };
  }
);

server.tool(
  "analyze_break_even",
  "Calculate break-even point, burn rate, and runway. Shows how many customers/units needed to reach profitability and how long current cash will last.",
  {
    monthly_fixed_costs: z.number().min(0).describe("Total monthly fixed costs (salaries, rent, SaaS tools, etc.) in dollars"),
    variable_cost_per_unit: z.number().min(0).describe("Variable cost per customer/unit per month in dollars"),
    revenue_per_unit: z.number().min(1).describe("Revenue per customer/unit per month in dollars"),
    current_monthly_revenue: z.number().min(0).describe("Current total monthly revenue in dollars"),
    cash_on_hand: z.number().min(0).describe("Total cash available in dollars"),
    monthly_customer_growth: z.number().min(0).describe("Net new customers added per month"),
  },
  async ({ monthly_fixed_costs, variable_cost_per_unit, revenue_per_unit, current_monthly_revenue, cash_on_hand, monthly_customer_growth }) => {
    const analysis = analyzeBreakEven(
      monthly_fixed_costs,
      variable_cost_per_unit,
      revenue_per_unit,
      current_monthly_revenue,
      cash_on_hand,
      monthly_customer_growth
    );

    const urgency =
      analysis.runway_months < 6
        ? "CRITICAL — less than 6 months runway"
        : analysis.runway_months < 12
          ? "CAUTION — less than 12 months runway"
          : "HEALTHY — 12+ months runway";

    const summary = [
      `Break-Even Analysis`,
      ``,
      `Fixed Costs:        ${formatCurrency(analysis.monthly_fixed_costs)}/mo`,
      `Variable Cost:      ${formatCurrency(analysis.variable_cost_per_unit)}/unit/mo`,
      `Revenue/Unit:       ${formatCurrency(analysis.revenue_per_unit)}/mo`,
      ``,
      `Break-Even Point:   ${analysis.break_even_units} units (${formatCurrency(analysis.break_even_revenue)}/mo)`,
      `Months to B/E:      ${analysis.months_to_break_even === 999 ? "N/A (no growth)" : analysis.months_to_break_even}`,
      ``,
      `Current State:`,
      `  Revenue:          ${formatCurrency(analysis.current_monthly_revenue)}/mo`,
      `  Costs:            ${formatCurrency(analysis.current_monthly_costs)}/mo`,
      `  Monthly Burn:     ${formatCurrency(analysis.monthly_burn)}`,
      `  Cash on Hand:     ${formatCurrency(cash_on_hand)}`,
      `  Runway:           ${analysis.runway_months === 999 ? "Profitable" : analysis.runway_months + " months"}`,
      ``,
      `Status: ${urgency}`,
    ];

    return {
      content: [
        { type: "text", text: summary.join("\n") },
        { type: "text", text: `\n\nRaw Data:\n${JSON.stringify(analysis, null, 2)}` },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(console.error);
