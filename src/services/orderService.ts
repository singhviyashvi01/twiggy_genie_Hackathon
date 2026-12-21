import crypto from 'node:crypto';
import mongoose, { type ClientSession } from 'mongoose';
import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import { Cart } from '../models/Cart';
import { Confirmation } from '../models/Confirmation';
import { Dish } from '../models/Dish';
import { Order, type OrderStatus } from '../models/Order';
import { Restaurant } from '../models/Restaurant';
import type { AuthenticatedUser } from '../types/domain';
import { calculateEta } from './etaService';
import { normalizeAllergens, validateDishPolicy } from './policyService';

const DELIVERY_FEE = 0;
const CANCELLABLE_STATUSES: OrderStatus[] = ['PLACED', 'ACCEPTED'];
const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
};

interface OrderSnapshot {
  restaurantId: string;
  restaurantSnapshot: { id: string; name: string; city: string; cuisine: string; lat: number; lng: number; rating: number; openHours: string; isOpen: boolean; priceBand: number };
  items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; lineTotal: number; vegType: string; jainFriendly: boolean; allergens: string[]; prepMinutes: number }>;
  subtotal: number;
  deliveryFee: number;
  total: number;
  etaMinutes: number;
  deliveryAddressSnapshot: { label?: string | null; city: string; lat: number; lng: number };
  policySnapshot: { diet: AuthenticatedUser['diet']; allergens: string[] };
  cartHash: string;
}

function hashSnapshot(snapshot: Pick<OrderSnapshot, 'restaurantId' | 'items' | 'deliveryAddressSnapshot' | 'policySnapshot'>): string {
  return crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function generateConfirmationId(): string {
  return `cnf_${crypto.randomBytes(32).toString('base64url')}`;
}

function generateOrderId(): string {
  return `ord_${crypto.randomBytes(16).toString('hex')}`;
}

function orderQuerySession<T extends { session: (session: ClientSession) => T }>(query: T, session?: ClientSession): T {
  return session ? query.session(session) : query;
}

async function buildOrderSnapshot(user: AuthenticatedUser, session?: ClientSession): Promise<OrderSnapshot> {
  const cartQuery = Cart.findOne({ userId: user.id });
  const cart = await orderQuerySession(cartQuery, session).lean();
  if (!cart || cart.items.length === 0) throw new AppError(400, 'EmptyCart', 'Cannot preview an empty cart');

  const restaurantQuery = Restaurant.findOne({ id: cart.restaurantId });
  const restaurant = await orderQuerySession(restaurantQuery, session).lean();
  if (!restaurant) throw new AppError(409, 'CatalogIntegrityError', 'Cart restaurant no longer exists');
  if (!restaurant.is_open) throw new AppError(409, 'RestaurantClosed', 'Restaurant is closed and cannot accept this order');

  const dishIds = cart.items.map((item) => item.dishId);
  const dishesQuery = Dish.find({ id: { $in: dishIds } });
  const dishes = await orderQuerySession(dishesQuery, session).lean();
  const dishesById = new Map(dishes.map((dish) => [dish.id, dish]));
  const items = cart.items.map((cartItem) => {
    const dish = dishesById.get(cartItem.dishId);
    if (!dish) throw new AppError(409, 'DishUnavailable', `Dish ${cartItem.dishId} is no longer available`);
    if (!Number.isInteger(cartItem.quantity) || cartItem.quantity < 1 || cartItem.quantity > 99) {
      throw new AppError(409, 'InvalidQuantity', `Invalid quantity for dish ${dish.id}`);
    }
    const policyIssues = validateDishPolicy(user, dish);
    if (policyIssues.length > 0) throw new AppError(409, 'PolicyViolation', policyIssues.join('; '));
    return {
      dishId: dish.id,
      name: dish.name,
      quantity: cartItem.quantity,
      unitPrice: dish.price,
      lineTotal: dish.price * cartItem.quantity,
      vegType: dish.veg_type,
      jainFriendly: dish.jain_friendly,
      allergens: [...dish.allergens],
      prepMinutes: dish.prep_minutes,
    };
  });

  if (!user.address || !Number.isFinite(user.address.lat) || !Number.isFinite(user.address.lng)) {
    throw new AppError(409, 'MissingDeliveryAddress', 'A saved delivery address with valid coordinates is required');
  }
  const prepMinutes = Math.max(...items.map((item) => item.prepMinutes));
  const eta = calculateEta(prepMinutes, restaurant, user.address);
  if (eta.etaMinutes === null) throw new AppError(409, 'MissingDeliveryAddress', eta.blockingIssue ?? 'Unable to calculate ETA');
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const deliveryAddressSnapshot = {
    label: user.address.label,
    city: user.address.city,
    lat: user.address.lat as number,
    lng: user.address.lng as number,
  };
  const policySnapshot = { diet: user.diet, allergens: normalizeAllergens(user.allergens) };
  const hashInput = { restaurantId: restaurant.id, items, deliveryAddressSnapshot, policySnapshot };
  return {
    restaurantId: restaurant.id,
    restaurantSnapshot: {
      id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine,
      lat: restaurant.lat, lng: restaurant.lng, rating: restaurant.rating, openHours: restaurant.open_hours,
      isOpen: restaurant.is_open, priceBand: restaurant.price_band,
    },
    items,
    subtotal,
    deliveryFee: DELIVERY_FEE,
    total: subtotal + DELIVERY_FEE,
    etaMinutes: eta.etaMinutes,
    deliveryAddressSnapshot,
    policySnapshot,
    cartHash: hashSnapshot(hashInput),
  };
}

function invalidConfirmation(message = 'Confirmation is invalid, expired, consumed, or belongs to another user'): AppError {
  return new AppError(409, 'InvalidConfirmation', message);
}

function buildOrder(userId: string, snapshot: OrderSnapshot, orderId: string) {
  const now = new Date();
  return {
    orderId,
    userId,
    restaurantId: snapshot.restaurantId,
    restaurantSnapshot: snapshot.restaurantSnapshot,
    items: snapshot.items,
    subtotal: snapshot.subtotal,
    deliveryFee: snapshot.deliveryFee,
    total: snapshot.total,
    etaMinutes: snapshot.etaMinutes,
    deliveryAddressSnapshot: snapshot.deliveryAddressSnapshot,
    status: 'PLACED' as const,
    statusHistory: [{ status: 'PLACED' as const, at: now }],
  };
}

export async function previewOrder(user: AuthenticatedUser) {
  const snapshot = await buildOrderSnapshot(user);
  const confirmationId = generateConfirmationId();
  const expiresAt = new Date(Date.now() + env.CONFIRMATION_TTL_SECONDS * 1000);
  await Confirmation.create({
    confirmationId,
    userId: user.id,
    cartHash: snapshot.cartHash,
    cartSnapshot: snapshot,
    subtotal: snapshot.subtotal,
    deliveryFee: snapshot.deliveryFee,
    total: snapshot.total,
    etaMinutes: snapshot.etaMinutes,
    expiresAt,
    consumedAt: null,
  });
  return {
    confirmationId,
    expiresAt,
    restaurant: snapshot.restaurantSnapshot,
    items: snapshot.items,
    subtotal: snapshot.subtotal,
    deliveryFee: snapshot.deliveryFee,
    total: snapshot.total,
    etaMinutes: snapshot.etaMinutes,
    deliveryAddress: snapshot.deliveryAddressSnapshot,
  };
}

export async function placeOrder(user: AuthenticatedUser, confirmationId: string) {
  const session = await mongoose.startSession();
  const orderId = generateOrderId();
  let createdOrder: ReturnType<typeof buildOrder> | null = null;
  try {
    await session.withTransaction(async () => {
      const confirmation = await Confirmation.findOne({
        confirmationId,
        userId: user.id,
        consumedAt: null,
        expiresAt: { $gt: new Date() },
      }).session(session).lean();
      if (!confirmation) throw invalidConfirmation();
      const snapshot = await buildOrderSnapshot(user, session);
      if (confirmation.cartHash !== snapshot.cartHash) throw invalidConfirmation('Cart, profile, address, or prices changed after preview');
      const consumed = await Confirmation.findOneAndUpdate(
        { _id: confirmation._id, userId: user.id, consumedAt: null, expiresAt: { $gt: new Date() }, cartHash: snapshot.cartHash },
        { $set: { consumedAt: new Date() } },
        { returnDocument: 'after', session },
      );
      if (!consumed) throw invalidConfirmation();
      createdOrder = buildOrder(user.id, snapshot, orderId);
      await Order.create([createdOrder], { session });
      await Cart.deleteOne({ userId: user.id }, { session });
    });
  } finally {
    await session.endSession();
  }
  if (!createdOrder) throw new AppError(500, 'OrderCreationFailed', 'Order could not be created');
  return createdOrder;
}

export async function getOrder(user: AuthenticatedUser, orderId: string) {
  const order = await Order.findOne({ orderId, userId: user.id }).lean();
  if (!order) throw new AppError(404, 'NotFound', 'Order not found');
  return order;
}

export async function getOrderHistory(user: AuthenticatedUser) {
  return Order.find({ userId: user.id }).sort({ createdAt: -1 }).lean();
}

export async function advanceOrder(user: AuthenticatedUser, orderId: string) {
  const order = await Order.findOne({ orderId, userId: user.id });
  if (!order) throw new AppError(404, 'NotFound', 'Order not found');
  const currentStatus = order.status as OrderStatus;
  const nextStatus = NEXT_STATUS[currentStatus];
  if (!nextStatus) throw new AppError(409, 'InvalidTransition', `Order cannot advance from ${order.status}`);
  const at = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, userId: user.id, status: currentStatus },
    { $set: { status: nextStatus }, $push: { statusHistory: { status: nextStatus, at } } },
    { returnDocument: 'after', runValidators: true },
  );
  if (!updated) throw new AppError(409, 'InvalidTransition', 'Order status changed before this transition was applied');
  return updated.toObject();
}

export async function cancelOrder(user: AuthenticatedUser, orderId: string) {
  const order = await Order.findOne({ orderId, userId: user.id });
  if (!order) throw new AppError(404, 'NotFound', 'Order not found');
  const currentStatus = order.status as OrderStatus;
  if (!CANCELLABLE_STATUSES.includes(currentStatus)) {
    throw new AppError(409, 'CancellationNotAllowed', `Order cannot be cancelled from ${order.status}`);
  }
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, userId: user.id, status: currentStatus },
    { $set: { status: 'CANCELLED' }, $push: { statusHistory: { status: 'CANCELLED', at: new Date() } } },
    { returnDocument: 'after', runValidators: true },
  );
  if (!updated) throw new AppError(409, 'CancellationNotAllowed', 'Order status changed before cancellation was applied');
  return updated.toObject();
}
