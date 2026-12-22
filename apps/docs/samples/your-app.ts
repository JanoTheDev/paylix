/** Stands for the reader's own code: their session and their database. */
export async function currentUser(): Promise<{ id: string } | null> {
  return { id: "user_123" };
}

export const orders = {
  async create(_order: { userId: string; checkoutId?: string }): Promise<{ id: string }> {
    return { id: "order_42" };
  },
  async saveCheckout(_orderId: string, _checkoutId: string): Promise<void> {},
  async latestFor(_userId: string): Promise<{ id: string; checkoutId: string } | null> {
    return null;
  },
  async markPaid(_orderId: string | undefined, _paymentId: string): Promise<void> {},
};

export const access = {
  async grant(_customerId: string): Promise<void> {},
  async end(_customerId: string): Promise<void> {},
};

export const events = {
  async isHandled(_eventId: string): Promise<boolean> {
    return false;
  },
  async markHandled(_eventId: string): Promise<void> {},
};
