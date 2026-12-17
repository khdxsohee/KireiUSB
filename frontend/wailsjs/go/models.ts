export namespace main {
	
	export class Device {
	    id: string;
	    number: number;
	    model: string;
	    sizeBytes: number;
	    bus: string;
	    letter: string;
	    fileSystem: string;
	    partitionStyle: string;
	    usedBytes: number;
	    volumeBytes: number;
	    volumeLabel: string;
	    removable: boolean;
	    ejected: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Device(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.number = source["number"];
	        this.model = source["model"];
	        this.sizeBytes = source["sizeBytes"];
	        this.bus = source["bus"];
	        this.letter = source["letter"];
	        this.fileSystem = source["fileSystem"];
	        this.partitionStyle = source["partitionStyle"];
	        this.usedBytes = source["usedBytes"];
	        this.volumeBytes = source["volumeBytes"];
	        this.volumeLabel = source["volumeLabel"];
	        this.removable = source["removable"];
	        this.ejected = source["ejected"];
	    }
	}
	export class FormatOptions {
	    deviceId: string;
	    fileSystem: string;
	    scheme: string;
	    label: string;
	    clusterSize: string;
	    quick: boolean;
	    eject: boolean;
	    isoPath: string;
	    imageOption: string;
	    wimIndex: number;
	    extLabel: boolean;
	    badBlocks: number;
	
	    static createFrom(source: any = {}) {
	        return new FormatOptions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.deviceId = source["deviceId"];
	        this.fileSystem = source["fileSystem"];
	        this.scheme = source["scheme"];
	        this.label = source["label"];
	        this.clusterSize = source["clusterSize"];
	        this.quick = source["quick"];
	        this.eject = source["eject"];
	        this.isoPath = source["isoPath"];
	        this.imageOption = source["imageOption"];
	        this.wimIndex = source["wimIndex"];
	        this.extLabel = source["extLabel"];
	        this.badBlocks = source["badBlocks"];
	    }
	}
	export class WIMEdition {
	    index: number;
	    name: string;
	
	    static createFrom(source: any = {}) {
	        return new WIMEdition(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.index = source["index"];
	        this.name = source["name"];
	    }
	}
	export class ISOInfo {
	    path: string;
	    name: string;
	    type: string;
	    label: string;
	    sizeBytes: number;
	    wimPath: string;
	    wimSize: number;
	    editions: WIMEdition[];
	
	    static createFrom(source: any = {}) {
	        return new ISOInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.name = source["name"];
	        this.type = source["type"];
	        this.label = source["label"];
	        this.sizeBytes = source["sizeBytes"];
	        this.wimPath = source["wimPath"];
	        this.wimSize = source["wimSize"];
	        this.editions = this.convertValues(source["editions"], WIMEdition);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

