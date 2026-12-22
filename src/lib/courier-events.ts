/** "shipment_rto_debit" is the return freight; "rto_risk_service_charge" is a fee on a normal order. */
export const isReturnEvent = (event: string) => /rto|return/i.test(event) && !/cod|risk/i.test(event);
