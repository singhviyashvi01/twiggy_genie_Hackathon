import crypto from 'node:crypto';
import { Dish } from '../models/Dish';
import { GroupOrder, type GroupOrderDocument } from '../models/GroupOrder';
import { GroupConfirmation } from '../models/GroupConfirmation';
import { Order } from '../models/Order';
import { Restaurant } from '../models/Restaurant';
import { User } from '../models/User';
import { AppError } from '../errors/AppError';
import type { AuthenticatedUser } from '../types/domain';
import { env } from '../config/env';
import { calculateEta } from './etaService';
import { validateDishPolicy } from './policyService';

const GROUP_TOTAL_ITEM_LIMIT = 999;

function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function newShareToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function newConfirmationId(): string {
  return `cnf_${crypto.randomBytes(32).toString('base64url')}`;
}

function hashSnapshot(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function newOrderId(): string {
  return `ord_${crypto.randomBytes(16).toString('hex')}`;
}

function snapshotMember(user: AuthenticatedUser) {
  return {
    userId: user.id,
    name: user.name || user.email.split('@')[0] || 'Guest',
    diet: user.diet,
    allergens: [...user.allergens],
    city: user.city,
    defaultBudget: user.defaultBudget,
  };
}

async function findGroup(shareToken: string): Promise<GroupOrderDocument> {
  const group = await GroupOrder.findOne({ tokenHash: tokenHash(shareToken) });
  if (!group || group.status !== 'ACTIVE') throw new AppError(404, 'GroupNotFound', 'This group order link is invalid or no longer active');
  return group;
}

function hasMember(group: GroupOrderDocument, userId: string): boolean {
  return group.members.some((member) => String(member.userId) === userId);
}

async function requireMember(shareToken: string, user: AuthenticatedUser): Promise<GroupOrderDocument> {
  const group = await findGroup(shareToken);
  if (!hasMember(group, user.id)) throw new AppError(403, 'GroupMembershipRequired', 'Join this group order before changing its cart');
  return group;
}

async function currentMembers(group: GroupOrderDocument) {
  const users = await User.find({ _id: { $in: group.members.map((member) => member.userId) } }).lean();
  if (users.length !== group.members.length) throw new AppError(409, 'GroupMemberUnavailable', 'A group member account is no longer available');
  const byId = new Map(users.map((user) => [String(user._id), user]));
  return group.members.map((member) => {
    const user = byId.get(String(member.userId));
    if (!user) throw new AppError(409, 'GroupMemberUnavailable', 'A group member account is no longer available');
    return {
      userId: String(user._id),
      name: user.name || user.email.split('@')[0] || 'Guest',
      diet: user.diet,
      allergens: [...user.allergens],
      city: user.city,
      defaultBudget: user.defaultBudget,
    };
  });
}

async function loadDish(dishId: string) {
  const dish = await Dish.findOne({ id: dishId }).lean();
  if (!dish) throw new AppError(404, 'NotFound', 'Dish not found');
  const restaurant = await Restaurant.findOne({ id: dish.restaurant_id }).lean();
  if (!restaurant) throw new AppError(409, 'CatalogIntegrityError', 'Dish has no restaurant');
  if (!restaurant.is_open) throw new AppError(409, 'RestaurantClosed', 'Closed restaurants cannot accept group items');
  return { dish, restaurant };
}

function policyConflict(member: { name: string; diet: AuthenticatedUser['diet']; allergens: string[]; defaultBudget: number }, dish: Awaited<ReturnType<typeof loadDish>>['dish']): string | undefined {
  const issues = validateDishPolicy(member, dish);
  if (issues.length > 0) return `${member.name}: ${issues.join('; ')}`;
  if (dish.price > member.defaultBudget) return `${member.name}: dish price ₹${dish.price} exceeds their saved budget of ₹${member.defaultBudget}`;
  return undefined;
}

async function validateForGroup(group: GroupOrderDocument, dish: Awaited<ReturnType<typeof loadDish>>['dish']) {
  const members = await currentMembers(group);
  const conflicts = members.map((member) => policyConflict(member, dish)).filter((issue): issue is string => Boolean(issue));
  if (conflicts.length > 0) {
    throw new AppError(409, 'GroupPolicyConflict', `This dish is not compatible with everyone in the group: ${conflicts.join(' | ')}`);
  }
  return members;
}

function itemCount(group: GroupOrderDocument): number {
  return group.items.reduce((total, item) => total + item.quantity, 0);
}

export async function createGroupOrder(user: AuthenticatedUser) {
  const shareToken = newShareToken();
  const group = await GroupOrder.create({
    tokenHash: tokenHash(shareToken),
    ownerId: user.id,
    members: [snapshotMember(user)],
    items: [],
  });
  return { groupId: group._id.toString(), shareToken, group: await serializeGroup(group, user) };
}

export async function joinGroupOrder(user: AuthenticatedUser, shareToken: string) {
  const group = await findGroup(shareToken);
  if (!hasMember(group, user.id)) {
    if (group.restaurantId) {
      const existingMembers = await currentMembers(group);
      const dishes = await Dish.find({ restaurant_id: group.restaurantId }).lean();
      const proposedMembers = [...existingMembers, snapshotMember(user)];
      if (!dishes.some((dish) => proposedMembers.every((member) => !policyConflict(member, dish)))) {
        throw new AppError(409, 'GroupIncompatible', 'No dish at this group restaurant fits every member’s saved diet, allergies and budget. Ask the host to choose a compatible restaurant.');
      }
    }
    group.members.push(snapshotMember(user));
    await group.save();
  }
  return serializeGroup(group, user);
}

export async function addGroupItem(user: AuthenticatedUser, shareToken: string, dishId: string, quantity: number) {
  const group = await requireMember(shareToken, user);
  const { dish, restaurant } = await loadDish(dishId);
  const members = await validateForGroup(group, dish);
  if (group.restaurantId && group.restaurantId !== restaurant.id) throw new AppError(409, 'MultipleRestaurants', 'A group cart can contain items from only one restaurant');
  if (itemCount(group) + quantity > GROUP_TOTAL_ITEM_LIMIT) throw new AppError(400, 'InvalidQuantity', `A group cart can contain at most ${GROUP_TOTAL_ITEM_LIMIT} items`);
  const adder = members.find((member) => member.userId === user.id);
  if (!adder) throw new AppError(403, 'GroupMembershipRequired', 'Join this group order before changing its cart');
  if (dish.price > adder.defaultBudget) throw new AppError(409, 'BudgetRestriction', `This dish costs ₹${dish.price}, above your saved budget of ₹${adder.defaultBudget}`);
  group.restaurantId = restaurant.id;
  const existing = group.items.find((item) => item.dishId === dish.id && String(item.addedByUserId) === user.id);
  if (existing) {
    existing.quantity += quantity;
    if (existing.quantity > 99) throw new AppError(400, 'InvalidQuantity', 'Each group member item is limited to quantity 99');
    existing.unitPrice = dish.price;
  } else {
    group.items.push({ itemId: crypto.randomUUID(), dishId: dish.id, quantity, unitPrice: dish.price, addedByUserId: user.id, addedByName: adder.name });
  }
  await group.save();
  return serializeGroup(group, user);
}

function canMutateItem(group: GroupOrderDocument, user: AuthenticatedUser, item: GroupOrderDocument['items'][number]): boolean {
  return String(group.ownerId) === user.id || String(item.addedByUserId) === user.id;
}

export async function updateGroupItem(user: AuthenticatedUser, shareToken: string, itemId: string, quantity: number) {
  const group = await requireMember(shareToken, user);
  const item = group.items.find((candidate) => candidate.itemId === itemId);
  if (!item) throw new AppError(404, 'NotFound', 'Group item not found');
  if (!canMutateItem(group, user, item)) throw new AppError(403, 'OwnershipDenied', 'You can only update your own group items');
  if (itemCount(group) - item.quantity + quantity > GROUP_TOTAL_ITEM_LIMIT) throw new AppError(400, 'InvalidQuantity', `A group cart can contain at most ${GROUP_TOTAL_ITEM_LIMIT} items`);
  const { dish } = await loadDish(item.dishId);
  await validateForGroup(group, dish);
  item.quantity = quantity;
  item.unitPrice = dish.price;
  await group.save();
  return serializeGroup(group, user);
}

export async function removeGroupItem(user: AuthenticatedUser, shareToken: string, itemId: string) {
  const group = await requireMember(shareToken, user);
  const item = group.items.find((candidate) => candidate.itemId === itemId);
  if (!item) throw new AppError(404, 'NotFound', 'Group item not found');
  if (!canMutateItem(group, user, item)) throw new AppError(403, 'OwnershipDenied', 'You can only remove your own group items');
  group.items = group.items.filter((candidate) => candidate.itemId !== itemId) as typeof group.items;
  if (group.items.length === 0) group.restaurantId = null;
  await group.save();
  return serializeGroup(group, user);
}

export async function compatibleGroupRestaurants(user: AuthenticatedUser, shareToken: string) {
  const group = await requireMember(shareToken, user);
  const members = await currentMembers(group);
  const restaurants = await Restaurant.find({ city: user.city, is_open: true }).lean();
  const output = [];
  for (const restaurant of restaurants) {
    if (group.restaurantId && group.restaurantId !== restaurant.id) continue;
    const dishes = await Dish.find({ restaurant_id: restaurant.id }).lean();
    const compatibleDishes = dishes.filter((dish) => members.every((member) => !policyConflict(member, dish)));
    if (compatibleDishes.length > 0) output.push({ restaurant, compatibleDishCount: compatibleDishes.length });
  }
  return output;
}

export async function getGroupOrder(user: AuthenticatedUser, shareToken: string) {
  const group = await requireMember(shareToken, user);
  return serializeGroup(group, user);
}

export async function serializeGroup(group: GroupOrderDocument, _viewer: AuthenticatedUser) {
  const members = await currentMembers(group);
  const restaurant = group.restaurantId ? await Restaurant.findOne({ id: group.restaurantId }).lean() : null;
  const dishes = group.items.length ? await Dish.find({ id: { $in: group.items.map((item) => item.dishId) } }).lean() : [];
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const items = group.items.map((item) => {
    const dish = byId.get(item.dishId);
    if (!dish) throw new AppError(409, 'CatalogIntegrityError', `Dish ${item.dishId} no longer exists`);
    return { itemId: item.itemId, dishId: dish.id, name: dish.name, quantity: item.quantity, unitPrice: dish.price, lineTotal: dish.price * item.quantity, addedByUserId: String(item.addedByUserId), addedByName: item.addedByName };
  });
  return { id: group._id.toString(), restaurantId: group.restaurantId, restaurant, members, items, total: items.reduce((sum, item) => sum + item.lineTotal, 0), status: group.status };
}

type GroupCheckoutSnapshot = {
  restaurantId: string;
  restaurantSnapshot: Record<string, unknown>;
  members: Array<{ userId: string; name: string; diet: string; allergens: string[]; defaultBudget: number }>;
  items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; lineTotal: number; vegType: string; jainFriendly: boolean; allergens: string[]; prepMinutes: number; addedByUserId: string; addedByName: string }>;
  subtotal: number;
  deliveryFee: number;
  total: number;
  etaMinutes: number;
  deliveryAddressSnapshot: { label?: string | null; city: string; lat: number; lng: number };
  cartHash: string;
};

async function requireGroupOwner(user: AuthenticatedUser, shareToken: string): Promise<GroupOrderDocument> {
  const group = await requireMember(shareToken, user);
  if (String(group.ownerId) !== user.id) throw new AppError(403, 'GroupOwnerRequired', 'Only the group host can preview or place the group order');
  return group;
}

async function buildGroupCheckoutSnapshot(user: AuthenticatedUser, shareToken: string): Promise<GroupCheckoutSnapshot> {
  const group = await requireGroupOwner(user, shareToken);
  if (!group.restaurantId || group.items.length === 0) throw new AppError(400, 'EmptyGroupCart', 'Choose a restaurant and add at least one dish before previewing');
  const { restaurant } = await loadDish(group.items[0].dishId);
  if (restaurant.id !== group.restaurantId) throw new AppError(409, 'CatalogIntegrityError', 'The group restaurant no longer matches its cart');
  const members = await currentMembers(group);
  if (!user.address || !Number.isFinite(user.address.lat) || !Number.isFinite(user.address.lng)) {
    throw new AppError(409, 'MissingDeliveryAddress', 'The host needs a saved delivery address with valid coordinates');
  }
  const dishes = await Dish.find({ id: { $in: group.items.map((item) => item.dishId) } }).lean();
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  const items = group.items.map((groupItem) => {
    const dish = byId.get(groupItem.dishId);
    if (!dish) throw new AppError(409, 'DishUnavailable', `Dish ${groupItem.dishId} is no longer available`);
    if (!Number.isInteger(groupItem.quantity) || groupItem.quantity < 1 || groupItem.quantity > 99) throw new AppError(409, 'InvalidQuantity', `Invalid quantity for dish ${dish.id}`);
    const conflicts = members.map((member) => policyConflict(member, dish)).filter((issue): issue is string => Boolean(issue));
    if (conflicts.length > 0) throw new AppError(409, 'GroupPolicyConflict', `The group cart is no longer compatible: ${conflicts.join(' | ')}`);
    return {
      dishId: dish.id, name: dish.name, quantity: groupItem.quantity, unitPrice: dish.price,
      lineTotal: dish.price * groupItem.quantity, vegType: dish.veg_type, jainFriendly: dish.jain_friendly,
      allergens: [...dish.allergens], prepMinutes: dish.prep_minutes,
      addedByUserId: String(groupItem.addedByUserId), addedByName: groupItem.addedByName,
    };
  });
  const eta = calculateEta(Math.max(...items.map((item) => item.prepMinutes)), restaurant, user.address);
  if (eta.etaMinutes === null) throw new AppError(409, 'MissingDeliveryAddress', eta.blockingIssue ?? 'Unable to calculate ETA');
  const deliveryAddressSnapshot = { label: user.address.label, city: user.address.city, lat: user.address.lat as number, lng: user.address.lng as number };
  const snapshotWithoutHash = {
    restaurantId: restaurant.id,
    restaurantSnapshot: { id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine, lat: restaurant.lat, lng: restaurant.lng, rating: restaurant.rating, openHours: restaurant.open_hours, isOpen: restaurant.is_open, priceBand: restaurant.price_band },
    members: members.map((member) => ({ userId: member.userId, name: member.name, diet: member.diet, allergens: [...member.allergens], defaultBudget: member.defaultBudget })),
    items, subtotal: items.reduce((sum, item) => sum + item.lineTotal, 0), deliveryFee: 0,
    deliveryAddressSnapshot, etaMinutes: eta.etaMinutes,
  };
  return { ...snapshotWithoutHash, total: snapshotWithoutHash.subtotal, cartHash: hashSnapshot(snapshotWithoutHash) };
}

export async function previewGroupOrder(user: AuthenticatedUser, shareToken: string) {
  const snapshot = await buildGroupCheckoutSnapshot(user, shareToken);
  const confirmationId = newConfirmationId();
  const expiresAt = new Date(Date.now() + env.CONFIRMATION_TTL_SECONDS * 1000);
  await GroupConfirmation.create({ confirmationHash: hashSnapshot(confirmationId), ownerId: user.id, groupTokenHash: tokenHash(shareToken), cartHash: snapshot.cartHash, cartSnapshot: snapshot, subtotal: snapshot.subtotal, deliveryFee: snapshot.deliveryFee, total: snapshot.total, etaMinutes: snapshot.etaMinutes, expiresAt, consumedAt: null });
  return { confirmationId, expiresAt, restaurant: snapshot.restaurantSnapshot, items: snapshot.items, subtotal: snapshot.subtotal, deliveryFee: snapshot.deliveryFee, total: snapshot.total, etaMinutes: snapshot.etaMinutes, deliveryAddress: snapshot.deliveryAddressSnapshot, members: snapshot.members };
}

export async function placeGroupOrder(user: AuthenticatedUser, shareToken: string, confirmationId: string) {
  const knownConfirmation = await GroupConfirmation.findOne({ confirmationHash: hashSnapshot(confirmationId), ownerId: user.id }).lean();
  if (knownConfirmation && (knownConfirmation.consumedAt || knownConfirmation.expiresAt.getTime() <= Date.now())) {
    throw new AppError(409, 'InvalidConfirmation', 'Group confirmation is invalid, expired, consumed, or the shared cart changed');
  }
  const snapshot = await buildGroupCheckoutSnapshot(user, shareToken);
  const confirmation = await GroupConfirmation.findOneAndUpdate(
    { confirmationHash: hashSnapshot(confirmationId), ownerId: user.id, groupTokenHash: tokenHash(shareToken), cartHash: snapshot.cartHash, consumedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { consumedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!confirmation) throw new AppError(409, 'InvalidConfirmation', 'Group confirmation is invalid, expired, consumed, or the shared cart changed');
  const orderId = newOrderId();
  const now = new Date();
  const order = {
    orderId, userId: user.id, restaurantId: snapshot.restaurantId, restaurantSnapshot: snapshot.restaurantSnapshot,
    items: snapshot.items.map(({ dishId, name, quantity, unitPrice, lineTotal, vegType, jainFriendly, allergens, prepMinutes }) => ({ dishId, name, quantity, unitPrice, lineTotal, vegType, jainFriendly, allergens, prepMinutes })),
    subtotal: snapshot.subtotal, deliveryFee: snapshot.deliveryFee, total: snapshot.total, etaMinutes: snapshot.etaMinutes,
    deliveryAddressSnapshot: snapshot.deliveryAddressSnapshot, status: 'PLACED' as const, statusHistory: [{ status: 'PLACED' as const, at: now }],
  };
  await Order.create(order);
  const group = await GroupOrder.findOne({ tokenHash: tokenHash(shareToken) }).select({ _id: 1 }).lean();
  if (group) await GroupOrder.updateOne({ _id: group._id, status: 'ACTIVE' }, { $set: { status: 'CHECKED_OUT' } });
  return order;
}
