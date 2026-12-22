/** Stands for your own login and database: replace what is in here. */
interface Order {
  id: string;
  userId: string;
  checkoutId?: string;
}

export async function currentUser(): Promise<{ id: string } | null> {
  return { id: "user_123" };
}

export const orders = {
  async create(order: { userId: string }): Promise<Order> {
    return { id: `order_${Date.now()}`, ...order };
  },
  async saveCheckout(orderId: string, checkoutId: string): Promise<void> {
    console.log("Checkout", checkoutId, "is for", orderId);
  },
  async latestFor(_userId: string): Promise<Order | null> {
    return null;
  },
  async markPaid(orderId: string | undefined, paymentId: string): Promise<void> {
    console.log("Paid:", orderId, "with", paymentId);
  },
};

export const access = {
  async grant(customerId: string): Promise<void> {
    console.log("Access for", customerId);
  },
  async end(customerId: string): Promise<void> {
    console.log("No more access for", customerId);
  },
};

export const events = {
  async isHandled(_eventId: string): Promise<boolean> {
    return false;
  },
  async markHandled(_eventId: string): Promise<void> {},
};
