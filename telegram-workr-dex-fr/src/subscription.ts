import Stripe from "stripe";
import { getUserSubscription, upsertUserSubscription } from "./db.js";
import type { UserSubscription, SubscriptionStatus } from "./types.js";

export const OWNER_USERNAMES = ["jluxury929"];
export const OWNER_CHAT_IDS: number[] = [];

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY ?? "";
const STRIPE_PRICE_ID   = process.env.STRIPE_PRICE_ID ?? "";

let _stripe: Stripe | null = null;

function getStripe(): Stripe {
  if (!_stripe) {
    if (!STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY is not set in environment.");
    _stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2023-10-16" });
  }
  return _stripe;
}

export const TRIAL_DAYS = 7;
export const PRICE_CAD  = 49;
export const CURRENCY   = "CAD";

export function isOwner(chatId: number, username?: string): boolean {
  if (OWNER_CHAT_IDS.includes(chatId)) return true;
  if (username && OWNER_USERNAMES.includes(username.toLowerCase().replace("@", ""))) return true;
  return false;
}

export function hasAccess(chatId: number, username?: string): boolean {
  if (isOwner(chatId, username)) return true;
  const sub = getUserSubscription(chatId);
  if (!sub) return false;
  const now = new Date();
  if (sub.status === "trialing") return !!(sub.trialEndsAt && new Date(sub.trialEndsAt) > now);
  if (sub.status === "active")   return !!(sub.currentPeriodEnd && new Date(sub.currentPeriodEnd) > now);
  return false;
}

export function getAccessInfo(chatId: number, username?: string): {
  hasAccess: boolean;
  isOwner: boolean;
  status: SubscriptionStatus | "owner";
  daysLeft?: number;
  expiresAt?: string;
} {
  if (isOwner(chatId, username)) return { hasAccess: true, isOwner: true, status: "owner" };

  const sub = getUserSubscription(chatId);
  if (!sub) return { hasAccess: false, isOwner: false, status: "none" };

  const now = new Date();

  if (sub.status === "trialing" && sub.trialEndsAt) {
    const trialEnd = new Date(sub.trialEndsAt);
    const daysLeft = Math.max(0, Math.ceil((trialEnd.getTime() - now.getTime()) / 86400000));
    if (trialEnd > now) return { hasAccess: true, isOwner: false, status: "trialing", daysLeft, expiresAt: trialEnd.toISOString() };
    return { hasAccess: false, isOwner: false, status: "trialing", daysLeft: 0 };
  }

  if (sub.status === "active" && sub.currentPeriodEnd) {
    const periodEnd = new Date(sub.currentPeriodEnd);
    const daysLeft  = Math.max(0, Math.ceil((periodEnd.getTime() - now.getTime()) / 86400000));
    if (periodEnd > now) return { hasAccess: true, isOwner: false, status: "active", daysLeft, expiresAt: periodEnd.toISOString() };
    return { hasAccess: false, isOwner: false, status: "active", daysLeft: 0 };
  }

  return { hasAccess: false, isOwner: false, status: sub.status };
}

export function startFreeTrial(chatId: number, username?: string): UserSubscription {
  const now      = new Date();
  const trialEnd = new Date(now.getTime() + TRIAL_DAYS * 86400000);
  const sub: UserSubscription = {
    chatId,
    telegramUsername: username,
    status: "trialing",
    trialStartedAt: now.toISOString(),
    trialEndsAt: trialEnd.toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  upsertUserSubscription(sub);
  return sub;
}

export async function createCheckoutSession(
  chatId: number,
  username?: string,
  email?: string
): Promise<{ url: string; sessionId: string }> {
  const stripe = getStripe();
  let customerId: string | undefined;
  const sub = getUserSubscription(chatId);
  if (sub?.stripeCustomerId) {
    customerId = sub.stripeCustomerId;
  } else {
    const customer = await stripe.customers.create({
      metadata: { telegram_chat_id: String(chatId), telegram_username: username ?? "" },
      ...(email ? { email } : {}),
    });
    customerId = customer.id;
  }

  const successUrl = `https://t.me/${process.env.BOT_USERNAME ?? "HydraFlashArbbBot"}?start=sub_success`;
  const cancelUrl  = `https://t.me/${process.env.BOT_USERNAME ?? "HydraFlashArbbBot"}?start=sub_cancel`;

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = STRIPE_PRICE_ID
    ? [{ price: STRIPE_PRICE_ID, quantity: 1 }]
    : [{
        price_data: {
          currency: "cad",
          product_data: { name: "HYDRA Flash Loan Arbitrage — PRO", description: "Full DEX arb access · Polygon Mainnet · Aave V3" },
          unit_amount: 4900,
          recurring: { interval: "month" },
        },
        quantity: 1,
      }];

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    payment_method_types: ["card"],
    mode: "subscription",
    line_items: lineItems,
    subscription_data: { metadata: { telegram_chat_id: String(chatId), telegram_username: username ?? "" } },
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: { telegram_chat_id: String(chatId), telegram_username: username ?? "" },
    allow_promotion_codes: true,
  });

  const now = new Date().toISOString();
  upsertUserSubscription({
    chatId,
    telegramUsername: username,
    stripeCustomerId: customerId,
    status: sub?.status ?? "none",
    createdAt: sub?.createdAt ?? now,
    updatedAt: now,
  });

  return { url: session.url!, sessionId: session.id };
}

export async function createBillingPortalSession(chatId: number): Promise<string | null> {
  const stripe = getStripe();
  const sub = getUserSubscription(chatId);
  if (!sub?.stripeCustomerId) return null;
  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: sub.stripeCustomerId,
      return_url: `https://t.me/${process.env.BOT_USERNAME ?? "HydraFlashArbbBot"}`,
    });
    return session.url;
  } catch { return null; }
}

export async function handleStripeWebhook(
  payload: Buffer,
  sig: string,
  webhookSecret: string
): Promise<{ chatId?: number; event: string } | null> {
  const stripe = getStripe();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(payload, sig, webhookSecret);
  } catch (err) {
    console.error("[Stripe] Webhook signature verification failed:", err);
    return null;
  }

  const now = new Date().toISOString();

  switch (event.type) {
    case "checkout.session.completed": {
      const session      = event.data.object as Stripe.Checkout.Session;
      const chatId       = parseInt(session.metadata?.telegram_chat_id ?? "0");
      const username     = session.metadata?.telegram_username;
      const subscriptionId = session.subscription as string;
      if (chatId && subscriptionId) {
        const stripeSub  = await stripe.subscriptions.retrieve(subscriptionId);
        const periodEnd  = new Date(stripeSub.current_period_end * 1000).toISOString();
        const existing   = getUserSubscription(chatId);
        upsertUserSubscription({ chatId, telegramUsername: username, stripeCustomerId: session.customer as string, stripeSubscriptionId: subscriptionId, status: "active", currentPeriodEnd: periodEnd, cancelAtPeriodEnd: stripeSub.cancel_at_period_end, createdAt: existing?.createdAt ?? now, updatedAt: now });
        return { chatId, event: "subscription_activated" };
      }
      break;
    }
    case "invoice.payment_succeeded": {
      const invoice        = event.data.object as Stripe.Invoice;
      const subscriptionId = invoice.subscription as string;
      if (!subscriptionId) break;
      const stripeSub  = await stripe.subscriptions.retrieve(subscriptionId);
      const chatId     = parseInt(stripeSub.metadata?.telegram_chat_id ?? "0");
      const username   = stripeSub.metadata?.telegram_username;
      const periodEnd  = new Date(stripeSub.current_period_end * 1000).toISOString();
      if (chatId) {
        const existing = getUserSubscription(chatId);
        upsertUserSubscription({ chatId, telegramUsername: username, stripeCustomerId: invoice.customer as string, stripeSubscriptionId: subscriptionId, status: "active", currentPeriodEnd: periodEnd, cancelAtPeriodEnd: stripeSub.cancel_at_period_end, createdAt: existing?.createdAt ?? now, updatedAt: now });
        return { chatId, event: "payment_renewed" };
      }
      break;
    }
    case "invoice.payment_failed": {
      const invoice        = event.data.object as Stripe.Invoice;
      const subscriptionId = invoice.subscription as string;
      if (!subscriptionId) break;
      const stripeSub = await stripe.subscriptions.retrieve(subscriptionId);
      const chatId    = parseInt(stripeSub.metadata?.telegram_chat_id ?? "0");
      if (chatId) {
        const existing = getUserSubscription(chatId);
        upsertUserSubscription({ chatId, stripeCustomerId: invoice.customer as string, stripeSubscriptionId: subscriptionId, status: "past_due", createdAt: existing?.createdAt ?? now, updatedAt: now });
        return { chatId, event: "payment_failed" };
      }
      break;
    }
    case "customer.subscription.deleted": {
      const stripeSub = event.data.object as Stripe.Subscription;
      const chatId    = parseInt(stripeSub.metadata?.telegram_chat_id ?? "0");
      if (chatId) {
        const existing = getUserSubscription(chatId);
        upsertUserSubscription({ chatId, stripeCustomerId: stripeSub.customer as string, stripeSubscriptionId: stripeSub.id, status: "canceled", createdAt: existing?.createdAt ?? now, updatedAt: now });
        return { chatId, event: "subscription_canceled" };
      }
      break;
    }
    case "customer.subscription.updated": {
      const stripeSub = event.data.object as Stripe.Subscription;
      const chatId    = parseInt(stripeSub.metadata?.telegram_chat_id ?? "0");
      if (chatId) {
        const periodEnd = new Date(stripeSub.current_period_end * 1000).toISOString();
        const existing  = getUserSubscription(chatId);
        upsertUserSubscription({ chatId, stripeCustomerId: stripeSub.customer as string, stripeSubscriptionId: stripeSub.id, status: stripeSub.status as SubscriptionStatus, currentPeriodEnd: periodEnd, cancelAtPeriodEnd: stripeSub.cancel_at_period_end, createdAt: existing?.createdAt ?? now, updatedAt: now });
        return { chatId, event: "subscription_updated" };
      }
      break;
    }
  }
  return null;
}
