import { sendEmail } from "../utils/mailer.js";
import User from "../models/User.js";
import SiteConfig from "../models/SiteConfig.js";
import logger from "../utils/logger.js";

// Event copy: subject line + email heading/intro.
const EVENT_COPY = {
  confirmed: {
    subject: (id) => `Order #${id} confirmed — thank you!`,
    heading: "Order Confirmed",
    intro: "Thank you for your order! We've received it and are getting it ready.",
  },
  processing: {
    subject: (id) => `Order #${id} is being prepared`,
    heading: "Order Being Prepared",
    intro: "Good news — your order is being prepared for shipment.",
  },
  shipped: {
    subject: (id) => `Order #${id} is on the way!`,
    heading: "Your Order Is On The Way",
    intro: "Your parcel has shipped. Here are the details:",
  },
  delivered: {
    subject: (id) => `Order #${id} delivered`,
    heading: "Order Delivered",
    intro: "Your order has been delivered. We hope you love it!",
  },
  cancelled: {
    subject: (id) => `Order #${id} cancelled`,
    heading: "Order Cancelled",
    intro:
      "Your order has been cancelled. If you did not expect this, please contact support.",
  },
};

// Map an Order.orderStatus value to an email event (null = send nothing).
export const statusToEvent = (status) =>
  ({
    processing: "processing",
    shipped: "shipped",
    delivered: "delivered",
    cancelled: "cancelled",
  })[status] || null;

const escapeHtml = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

const rs = (n) => `Rs. ${(Number(n) || 0).toLocaleString()}`;

const buildEmailHtml = ({ order, event, buyer, brand }) => {
  const copy = EVENT_COPY[event];
  const orderNo = String(order._id).slice(-8);
  const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3001";
  const addr = order.shippingAddress || {};
  const items = (order.items || [])
    .map(
      (it) => `
        <tr>
          <td style="padding: 8px 0; color: #374151;">${escapeHtml(it.name || "Item")}${it.quantity > 1 ? ` × ${it.quantity}` : ""}</td>
          <td style="padding: 8px 0; text-align: right; color: #374151;">${rs((it.price || 0) * (it.quantity || 1))}</td>
        </tr>`
    )
    .join("");
  const trackingBlock =
    order.trackingNumber && (event === "shipped" || event === "delivered")
      ? `
        <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 16px 0;">
          <p style="margin: 0; color: #1e40af; font-size: 14px;"><strong>Tracking number:</strong> ${escapeHtml(order.trackingNumber)}${order.courier ? ` (${escapeHtml(order.courier)})` : ""}</p>
        </div>`
      : "";

  return `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <div style="background: linear-gradient(135deg, #f85606, #f37021); padding: 20px; text-align: center; border-radius: 12px 12px 0 0;">
        <h1 style="color: white; margin: 0; font-size: 24px;">${escapeHtml(copy.heading)}</h1>
      </div>
      <div style="border: 1px solid #e5e7eb; border-top: none; padding: 30px; border-radius: 0 0 12px 12px;">
        <p style="font-size: 16px; color: #374151;">Hi ${escapeHtml(buyer.name || "there")},</p>
        <p style="font-size: 16px; color: #374151;">${escapeHtml(copy.intro)}</p>
        <div style="background: #f9fafb; border-radius: 8px; padding: 20px; margin: 20px 0;">
          <table style="width: 100%; font-size: 14px; color: #374151;">
            <tr><td style="padding: 8px 0;"><strong>Order number:</strong></td><td>#${orderNo}</td></tr>
            <tr><td style="padding: 8px 0;"><strong>Payment:</strong></td><td>${order.paymentMethod === "cod" ? "Cash on Delivery" : "Card"}</td></tr>
          </table>
          <table style="width: 100%; font-size: 14px; border-top: 1px solid #e5e7eb; margin-top: 8px;">
            ${items}
            <tr><td style="padding: 8px 0; color: #374151;">Delivery</td><td style="padding: 8px 0; text-align: right; color: #374151;">${order.shippingCost > 0 ? rs(order.shippingCost) : "Free"}</td></tr>
            <tr><td style="padding: 8px 0;"><strong>Total</strong></td><td style="padding: 8px 0; text-align: right;"><strong>${rs(order.totalPrice)}</strong></td></tr>
          </table>
        </div>
        ${trackingBlock}
        ${addr.fullName || addr.address ? `
        <div style="background: #f9fafb; border-radius: 8px; padding: 16px; margin: 16px 0; font-size: 14px; color: #374151;">
          <strong>Delivering to:</strong><br/>
          ${escapeHtml(addr.fullName || "")}<br/>
          ${escapeHtml(addr.address || "")}${addr.city ? `, ${escapeHtml(addr.city)}` : ""}<br/>
          ${addr.phone ? `Phone: ${escapeHtml(addr.phone)}` : ""}
        </div>` : ""}
        <div style="text-align: center; margin: 24px 0;">
          <a href="${frontendUrl}/orders/${order._id}" style="background: #f85606; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-size: 15px; font-weight: bold; display: inline-block;">View Order</a>
        </div>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;"/>
        <p style="color: #9ca3af; font-size: 12px; text-align: center;">${escapeHtml(brand)}</p>
      </div>
    </div>
  `;
};

// Build + send one status email. Throws on unknown event / missing buyer.
export const sendOrderEmail = async (order, event) => {
  if (!order) throw new Error("sendOrderEmail requires an order");
  if (!EVENT_COPY[event]) throw new Error(`Unknown order email event: ${event}`);

  // order.user may be a populated doc or a bare ObjectId
  const buyer = order.user?.email
    ? order.user
    : await User.findById(order.user?._id || order.user).select("name email");
  if (!buyer?.email) throw new Error(`Order ${order._id} has no buyer email`);

  const config = await SiteConfig.findOne();
  const brand = config?.brandName || "MYBRAND";
  const orderNo = String(order._id).slice(-8);

  await sendEmail({
    to: buyer.email,
    subject: EVENT_COPY[event].subject(orderNo),
    html: buildEmailHtml({ order, event, buyer, brand }),
  });
};

// Fire-and-forget wrapper — never rejects, never blocks the caller.
// Same pattern as sendLoginAlert usage in usersController.
export const queueOrderEmail = (order, event) => {
  sendOrderEmail(order, event).catch((err) =>
    logger.error(
      `[OrderEmail] Failed to send "${event}" email for order ${order?._id}:`,
      err.message
    )
  );
};