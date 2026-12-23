import { Cart, type CartDocument } from '../models/Cart';
import { Dish } from '../models/Dish';
import { Restaurant } from '../models/Restaurant';
import type { AuthenticatedUser } from '../types/domain';
import { AppError } from '../errors/AppError';
import { calculateEta } from './etaService';
import { validateDishPolicy } from './policyService';

const MAX_CART_ITEM_QUANTITY = 99;

async function loadDishAndRestaurant(dishId: string) {
  const dish = await Dish.findOne({ id: dishId }).lean();
  if (!dish) throw new AppError(404, 'NotFound', 'Dish not found');
  const restaurant = await Restaurant.findOne({ id: dish.restaurant_id }).lean();
  if (!restaurant) throw new AppError(409, 'CatalogIntegrityError', 'Dish has no restaurant');
  if (!restaurant.is_open) throw new AppError(409, 'RestaurantClosed', 'Closed restaurants cannot accept cart items');
  return { dish, restaurant };
}

function assertQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CART_ITEM_QUANTITY) {
    throw new AppError(400, 'InvalidQuantity', `Quantity must be an integer from 1 to ${MAX_CART_ITEM_QUANTITY}`);
  }
}

function assertPolicy(user: AuthenticatedUser, dish: Awaited<ReturnType<typeof loadDishAndRestaurant>>['dish']): void {
  const issues = validateDishPolicy(user, dish);
  if (issues.length > 0) throw new AppError(409, 'PolicyViolation', issues.join('; '));
}

async function serializeCart(cart: CartDocument | null, user: AuthenticatedUser) {
  if (!cart) return null;
  const restaurant = await Restaurant.findOne({ id: cart.restaurantId }).lean();
  if (!restaurant) throw new AppError(409, 'CatalogIntegrityError', 'Cart restaurant no longer exists');
  const dishes = await Dish.find({ id: { $in: cart.items.map((item) => item.dishId) } }).lean();
  const dishesById = new Map(dishes.map((dish) => [dish.id, dish]));
  const items = cart.items.map((item) => {
    const dish = dishesById.get(item.dishId);
    if (!dish) throw new AppError(409, 'CatalogIntegrityError', `Cart dish ${item.dishId} no longer exists`);
    return {
      dishId: dish.id,
      name: dish.name,
      quantity: item.quantity,
      unitPrice: dish.price,
      lineTotal: dish.price * item.quantity,
      prepMinutes: dish.prep_minutes,
      spiceLevel: dish.spice_level,
    };
  });
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const prepMinutes = items.length > 0 ? Math.max(...items.map((item) => item.prepMinutes)) : 0;
  const eta = calculateEta(prepMinutes, restaurant, user.address);
  await Cart.updateOne({ _id: cart._id }, { $set: { subtotal, updatedAt: new Date() } });
  return { id: cart._id.toString(), restaurantId: cart.restaurantId, restaurant, items, subtotal, eta };
}

export async function getCart(user: AuthenticatedUser) {
  const cart = await Cart.findOne({ userId: user.id });
  return serializeCart(cart, user);
}

export async function addCartItem(user: AuthenticatedUser, dishId: string, quantity: number) {
  assertQuantity(quantity);
  const { dish, restaurant } = await loadDishAndRestaurant(dishId);
  assertPolicy(user, dish);
  let cart = await Cart.findOne({ userId: user.id });
  if (!cart) cart = new Cart({ userId: user.id, restaurantId: restaurant.id, items: [] });
  if (cart.items.length > 0 && cart.restaurantId !== restaurant.id) {
    throw new AppError(409, 'MultipleRestaurants', 'A cart can contain items from only one restaurant');
  }
  if (cart.items.length === 0) cart.restaurantId = restaurant.id;
  const existing = cart.items.find((item) => item.dishId === dish.id);
  const nextQuantity = (existing?.quantity ?? 0) + quantity;
  assertQuantity(nextQuantity);
  if (existing) {
    existing.quantity = nextQuantity;
    existing.unitPrice = dish.price;
  } else {
    cart.items.push({ dishId: dish.id, quantity, unitPrice: dish.price });
  }
  await cart.save();
  return serializeCart(cart, user);
}

export async function updateCartItem(user: AuthenticatedUser, dishId: string, quantity: number) {
  assertQuantity(quantity);
  const { dish } = await loadDishAndRestaurant(dishId);
  assertPolicy(user, dish);
  const cart = await Cart.findOne({ userId: user.id });
  if (!cart || cart.items.every((item) => item.dishId !== dishId)) throw new AppError(404, 'NotFound', 'Cart item not found');
  const item = cart.items.find((cartItem) => cartItem.dishId === dishId)!;
  item.quantity = quantity;
  item.unitPrice = dish.price;
  await cart.save();
  return serializeCart(cart, user);
}

export async function removeCartItem(user: AuthenticatedUser, dishId: string) {
  const cart = await Cart.findOne({ userId: user.id });
  if (!cart || cart.items.every((item) => item.dishId !== dishId)) throw new AppError(404, 'NotFound', 'Cart item not found');
  cart.items = cart.items.filter((item) => item.dishId !== dishId) as typeof cart.items;
  await cart.save();
  return serializeCart(cart, user);
}
